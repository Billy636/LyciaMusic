use id3::TagLike;
use lofty::config::ParseOptions;
use lofty::file::{AudioFile, FileType, TaggedFile, TaggedFileExt};
use lofty::mp4::{AtomData, AtomIdent, Mp4File};
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::probe::Probe;
use lofty::properties::FileProperties;
use lofty::tag::{Accessor, ItemKey, ItemValue, Tag, TagItem, TagType};
use std::fs::File;
use std::io::{BufReader, Cursor, Read, Seek, SeekFrom};
use std::path::Path;

#[derive(Default, Debug, Clone, PartialEq, Eq)]
pub struct TagTextMetadata {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub artist_names: Vec<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
}

#[derive(Default, Debug, Clone, PartialEq, Eq)]
pub struct TagDetailMetadata {
    pub genre: Option<String>,
    pub year: Option<String>,
    pub track_number: Option<String>,
    pub disc_number: Option<String>,
    pub comment: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EmbeddedLyricsMatch {
    pub tag_type: TagType,
    pub item_key: ItemKey,
    pub description: String,
    pub text: String,
}

pub fn read_tagged_file_from_path(path: &Path) -> lofty::error::Result<TaggedFile> {
    read_tagged_file_from_path_with_cover_mode(path, true)
}

pub fn read_tagged_file_from_path_for_scan(path: &Path) -> lofty::error::Result<TaggedFile> {
    read_tagged_file_from_path_with_cover_mode(path, false)
}

fn read_tagged_file_from_path_with_cover_mode(
    path: &Path,
    read_cover_art: bool,
) -> lofty::error::Result<TaggedFile> {
    let options = ParseOptions::new().read_cover_art(read_cover_art);

    let probe = Probe::open(path)?.guess_file_type()?;
    let result = if probe.file_type() == Some(FileType::Mp4) {
        read_mp4_with_artist_credits(&mut probe.into_inner(), options)
    } else {
        probe.options(options).read()
    };
    match result {
        Ok(mut tagged_file) => {
            prefer_leading_id3v2_text(path, &mut tagged_file);
            Ok(tagged_file)
        }
        Err(original_err) if is_wav_path(path) => {
            read_salvaged_wav_tags(path, read_cover_art).map_err(|_| original_err)
        }
        Err(original_err) if is_mpeg_path(path) => {
            read_salvaged_id3_tags(path, read_cover_art).map_err(|_| original_err)
        }
        Err(original_err) if is_bad_timestamp_error(&original_err) => {
            read_salvaged_id3_tags(path, read_cover_art).map_err(|_| original_err)
        }
        Err(original_err) if is_mp4_path(path) => {
            read_salvaged_mp4_tags(path, read_cover_art).map_err(|_| original_err)
        }
        Err(original_err) => Err(original_err),
    }
}

fn read_mp4_with_artist_credits(
    reader: &mut (impl Read + Seek),
    options: ParseOptions,
) -> lofty::error::Result<TaggedFile> {
    let file = Mp4File::read_from(reader, options)?;
    // Lofty's generic MP4 tag conversion keeps only the first data value of each atom.
    let mut credits = Vec::new();
    if let Some(ilst) = file.ilst() {
        for atom in ilst {
            let key = match atom.ident() {
                AtomIdent::Fourcc(ident) if ident == b"\xa9ART" => ItemKey::TrackArtist,
                AtomIdent::Fourcc(ident) if ident == b"aART" => ItemKey::AlbumArtist,
                AtomIdent::Freeform { mean, name }
                    if mean.eq_ignore_ascii_case("com.apple.iTunes")
                        && ["ARTISTS", "ALBUMARTISTS"]
                            .iter()
                            .any(|field| name.eq_ignore_ascii_case(field)) =>
                {
                    ItemKey::Unknown(format!("----:{mean}:{name}"))
                }
                _ => continue,
            };
            let values = atom
                .data()
                .filter_map(|value| match value {
                    AtomData::UTF8(text) | AtomData::UTF16(text) => clean_text(text),
                    _ => None,
                })
                .collect::<Vec<_>>();
            if !values.is_empty() {
                credits.push((key, values));
            }
        }
    }
    let mut tagged: TaggedFile = file.into();
    if let Some(tag) = tagged.tag_mut(TagType::Mp4Ilst) {
        for (key, _) in &credits {
            tag.remove_key(key);
        }
        for (key, values) in credits {
            for value in values {
                tag.push_unchecked(TagItem::new(key.clone(), ItemValue::Text(value)));
            }
        }
    }
    Ok(tagged)
}

pub fn extract_text_metadata<T>(tagged_file: &T) -> TagTextMetadata
where
    T: TaggedFileExt + ?Sized,
{
    let mut metadata = TagTextMetadata::default();

    for tag in ordered_tags(tagged_file) {
        if metadata.title.is_none() {
            metadata.title = read_title(tag);
        }

        if metadata.artist.is_none() && metadata.artist_names.is_empty() {
            let native_names = read_credit_values(tag, Some(&ItemKey::TrackArtist), &["ARTIST"]);
            let explicit_names = read_credit_values(tag, None, ARTIST_CREDIT_TAGS);
            metadata.artist = if !native_names.is_empty() {
                Some(native_names.join(" / "))
            } else if !explicit_names.is_empty() {
                Some(explicit_names.join(" / "))
            } else {
                read_artist(tag)
            };
            if !explicit_names.is_empty() {
                metadata.artist_names = explicit_names;
            } else if native_names.len() > 1 {
                metadata.artist_names = native_names;
            }
        }

        if metadata.album.is_none() {
            metadata.album = read_album(tag);
        }

        if metadata.album_artist.is_none() {
            metadata.album_artist = read_album_artist(tag);
        }

        if metadata.title.is_some()
            && metadata.artist.is_some()
            && metadata.album.is_some()
            && metadata.album_artist.is_some()
        {
            break;
        }
    }

    metadata
}

pub fn extract_detail_metadata<T>(tagged_file: &T) -> TagDetailMetadata
where
    T: TaggedFileExt + ?Sized,
{
    let mut metadata = TagDetailMetadata::default();

    for tag in ordered_tags(tagged_file) {
        if metadata.genre.is_none() {
            metadata.genre = tag
                .genre()
                .as_deref()
                .and_then(clean_text)
                .or_else(|| read_tag_text(tag, &[], &["GENRE", "TCON", "IGNR"]));
        }

        if metadata.year.is_none() {
            metadata.year = tag
                .get_string(&ItemKey::RecordingDate)
                .and_then(clean_text)
                .or_else(|| read_tag_text(tag, &[], &["DATE", "YEAR", "TYER", "TDRC", "ICRD"]));
        }

        if metadata.track_number.is_none() {
            metadata.track_number = tag.track().map(|value| value.to_string()).or_else(|| {
                read_tag_text(
                    tag,
                    &[ItemKey::TrackNumber],
                    &["TRACKNUMBER", "TRCK", "TRACK", "ITRK", "IPRT"],
                )
            });
        }

        if metadata.disc_number.is_none() {
            metadata.disc_number = tag.disk().map(|value| value.to_string()).or_else(|| {
                read_tag_text(
                    tag,
                    &[ItemKey::DiscNumber],
                    &["DISCNUMBER", "DISC", "DISK", "TPOS"],
                )
            });
        }

        if metadata.comment.is_none() {
            metadata.comment = tag
                .get_string(&ItemKey::Comment)
                .and_then(clean_text)
                .or_else(|| {
                    tag.items().find_map(|item| match item.key() {
                        ItemKey::Comment | ItemKey::Description => item_text(item),
                        ItemKey::Unknown(key)
                            if matches!(
                                key.to_ascii_uppercase().as_str(),
                                "COMMENT" | "COMMENTS" | "DESCRIPTION"
                            ) =>
                        {
                            item_text(item)
                        }
                        _ => None,
                    })
                });
        }

        if metadata.genre.is_some()
            && metadata.year.is_some()
            && metadata.track_number.is_some()
            && metadata.disc_number.is_some()
            && metadata.comment.is_some()
        {
            break;
        }
    }

    metadata
}

pub fn extract_embedded_lyrics<T>(tagged_file: &T) -> Option<String>
where
    T: TaggedFileExt + ?Sized,
{
    extract_embedded_lyrics_match(tagged_file).map(|lyrics_match| lyrics_match.text)
}

pub fn extract_embedded_lyrics_match<T>(tagged_file: &T) -> Option<EmbeddedLyricsMatch>
where
    T: TaggedFileExt + ?Sized,
{
    let tags = ordered_tags(tagged_file);

    for tag in &tags {
        if let Some(lyrics) = tag.get_string(&ItemKey::Lyrics).and_then(clean_text) {
            return Some(EmbeddedLyricsMatch {
                tag_type: tag.tag_type(),
                item_key: ItemKey::Lyrics,
                description: String::new(),
                text: lyrics,
            });
        }
    }

    for tag in &tags {
        for item in tag.items() {
            let Some(text) = item_text(item) else {
                continue;
            };

            let is_explicit_lyrics_field = match item.key() {
                ItemKey::Comment | ItemKey::Description => true,
                ItemKey::Unknown(key) => looks_like_lyrics_key(key),
                _ => false,
            } || looks_like_lyrics_description(item.description());

            if is_explicit_lyrics_field && seems_like_lyrics_text(&text) {
                return Some(EmbeddedLyricsMatch {
                    tag_type: tag.tag_type(),
                    item_key: item.key().clone(),
                    description: item.description().to_string(),
                    text,
                });
            }
        }
    }

    for tag in &tags {
        for item in tag.items() {
            let Some(text) = item_text(item) else {
                continue;
            };

            if contains_lrc_timestamp(&text) {
                return Some(EmbeddedLyricsMatch {
                    tag_type: tag.tag_type(),
                    item_key: item.key().clone(),
                    description: item.description().to_string(),
                    text,
                });
            }
        }
    }

    None
}

pub fn find_embedded_picture<'a, T>(tagged_file: &'a T) -> Option<&'a Picture>
where
    T: TaggedFileExt + ?Sized,
{
    let tags = ordered_tags(tagged_file);

    for tag in &tags {
        if let Some(picture) = tag
            .pictures()
            .iter()
            .find(|picture| picture.pic_type() == PictureType::CoverFront)
        {
            return Some(picture);
        }
    }

    for tag in &tags {
        if let Some(picture) = tag.pictures().first() {
            return Some(picture);
        }
    }

    None
}

pub fn find_embedded_artist_picture<'a, T>(tagged_file: &'a T) -> Option<&'a Picture>
where
    T: TaggedFileExt + ?Sized,
{
    let tags = ordered_tags(tagged_file);

    for tag in &tags {
        if let Some(picture) = tag
            .pictures()
            .iter()
            .find(|picture| picture.pic_type() == PictureType::Artist)
        {
            return Some(picture);
        }
    }

    None
}

pub fn contains_lrc_timestamp(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut index = 0usize;

    while index < bytes.len() {
        if bytes[index] == b'[' {
            let mut cursor = index + 1;
            let mut minutes_digits = 0usize;

            while cursor < bytes.len() && bytes[cursor].is_ascii_digit() {
                minutes_digits += 1;
                cursor += 1;
            }

            if minutes_digits > 0 && cursor < bytes.len() && bytes[cursor] == b':' {
                cursor += 1;

                if cursor + 1 < bytes.len()
                    && bytes[cursor].is_ascii_digit()
                    && bytes[cursor + 1].is_ascii_digit()
                {
                    cursor += 2;

                    if cursor < bytes.len() && bytes[cursor] == b'.' {
                        cursor += 1;
                        let mut fraction_digits = 0usize;
                        while cursor < bytes.len() && bytes[cursor].is_ascii_digit() {
                            fraction_digits += 1;
                            cursor += 1;
                        }

                        if fraction_digits > 0 && cursor < bytes.len() && bytes[cursor] == b']' {
                            return true;
                        }
                    } else if cursor < bytes.len() && bytes[cursor] == b']' {
                        return true;
                    }
                }
            }
        }

        index += 1;
    }

    false
}

pub fn is_mp4_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| matches!(ext.to_ascii_lowercase().as_str(), "m4a" | "m4b" | "m4p" | "mp4"))
        .unwrap_or(false)
}

pub struct OffsetReader<R> {
    inner: R,
    offset: u64,
}

impl<R> OffsetReader<R> {
    pub fn new(inner: R, offset: u64) -> Self {
        Self { inner, offset }
    }
}

impl<R: Read + Seek> Read for OffsetReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.inner.read(buf)
    }
}

impl<R: Read + Seek> Seek for OffsetReader<R> {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        match pos {
            SeekFrom::Start(p) => {
                let actual = self.inner.seek(SeekFrom::Start(p.saturating_add(self.offset)))?;
                Ok(actual.saturating_sub(self.offset))
            }
            SeekFrom::Current(p) => {
                let actual = self.inner.seek(SeekFrom::Current(p))?;
                Ok(actual.saturating_sub(self.offset))
            }
            SeekFrom::End(p) => {
                let actual = self.inner.seek(SeekFrom::End(p))?;
                Ok(actual.saturating_sub(self.offset))
            }
        }
    }
}

pub fn find_ftyp_offset<R: Read + Seek>(reader: &mut R) -> Result<u64, ()> {
    let mut buffer = [0u8; 64 * 1024];
    reader.seek(SeekFrom::Start(0)).map_err(|_| ())?;
    let n = reader.read(&mut buffer).map_err(|_| ())?;
    if n < 8 {
        return Err(());
    }
    for i in 4..n.saturating_sub(3) {
        if &buffer[i..i + 4] == b"ftyp" {
            let box_start = (i - 4) as u64;
            reader.seek(SeekFrom::Start(box_start)).map_err(|_| ())?;
            return Ok(box_start);
        }
    }
    Err(())
}

fn read_salvaged_mp4_tags(path: &Path, read_cover_art: bool) -> Result<TaggedFile, ()> {
    let file = File::open(path).map_err(|_| ())?;
    let mut reader = BufReader::new(file);
    let mut tags = Vec::new();

    let mp4_start = match read_leading_id3_tag(&mut reader, &mut tags, read_cover_art)? {
        Some(id3_size) => id3_size,
        None => find_ftyp_offset(&mut reader).unwrap_or(0),
    };

    let offset_file = File::open(path).map_err(|_| ())?;
    let offset_reader = OffsetReader::new(offset_file, mp4_start);
    let options = ParseOptions::new()
        .read_cover_art(read_cover_art)
        .parsing_mode(lofty::config::ParsingMode::Relaxed);

    if let Ok(mut tf) = read_mp4_with_artist_credits(&mut BufReader::new(offset_reader), options) {
        for tag in tags {
            tf.insert_tag(tag);
        }
        return Ok(tf);
    }

    if !tags.is_empty() {
        return Ok(TaggedFile::new(
            FileType::Mp4,
            FileProperties::default(),
            tags,
        ));
    }

    Err(())
}

pub fn probe_mp4_duration(path: &Path) -> Option<u32> {
    let mut file = File::open(path).ok()?;
    let file_len = file.metadata().ok()?.len();

    let start_offset = find_ftyp_offset(&mut file).unwrap_or(0);
    file.seek(SeekFrom::Start(start_offset)).ok()?;

    let mut mvhd_timescale = None;
    let mut mvhd_duration = None;
    let mut mehd_duration = None;
    let mut sidx_duration = None;
    let mut mdhd_duration = None;

    let mut buf = [0u8; 8];
    while let Ok(_) = file.read_exact(&mut buf) {
        let size = u32::from_be_bytes([buf[0], buf[1], buf[2], buf[3]]) as u64;
        let fourcc = match std::str::from_utf8(&buf[4..8]) {
            Ok(s) => s,
            Err(_) => break,
        };
        let cur = match file.stream_position() {
            Ok(pos) => pos,
            Err(_) => break,
        };
        let (_box_data_start, box_data_end) = if size == 1 {
            let mut large = [0u8; 8];
            if file.read_exact(&mut large).is_err() {
                break;
            }
            let lsize = u64::from_be_bytes(large);
            (cur + 8, cur - 8 + lsize)
        } else if size == 0 {
            (cur, file_len)
        } else if size >= 8 {
            (cur, cur - 8 + size)
        } else {
            break;
        };

        if fourcc == "sidx" && sidx_duration.is_none() {
            let mut sidx_header = [0u8; 12];
            if file.read_exact(&mut sidx_header).is_ok() {
                let version = sidx_header[0];
                let timescale = u32::from_be_bytes([
                    sidx_header[4],
                    sidx_header[5],
                    sidx_header[6],
                    sidx_header[7],
                ]);
                let skip = if version == 0 { 8 } else { 16 };
                let _ = file.seek(SeekFrom::Current(skip));
                let mut count_buf = [0u8; 4];
                if file.read_exact(&mut count_buf).is_ok() {
                    let ref_count = u16::from_be_bytes([count_buf[2], count_buf[3]]) as usize;
                    let mut total_dur: u64 = 0;
                    for _ in 0..ref_count {
                        let mut ref_buf = [0u8; 12];
                        if file.read_exact(&mut ref_buf).is_err() {
                            break;
                        }
                        let sub_dur = u32::from_be_bytes([
                            ref_buf[4], ref_buf[5], ref_buf[6], ref_buf[7],
                        ]) as u64;
                        total_dur = total_dur.saturating_add(sub_dur);
                    }
                    if timescale > 0 && total_dur > 0 {
                        sidx_duration = Some((total_dur / timescale as u64) as u32);
                    }
                }
            }
        } else if fourcc == "moov" {
            let moov_end = box_data_end;
            while let Ok(cur_pos) = file.stream_position() {
                if cur_pos >= moov_end {
                    break;
                }
                let mut c_buf = [0u8; 8];
                if file.read_exact(&mut c_buf).is_err() {
                    break;
                }
                let c_size = u32::from_be_bytes([c_buf[0], c_buf[1], c_buf[2], c_buf[3]]) as u64;
                let c_fourcc = match std::str::from_utf8(&c_buf[4..8]) {
                    Ok(s) => s,
                    Err(_) => break,
                };
                let c_data_start = match file.stream_position() {
                    Ok(pos) => pos,
                    Err(_) => break,
                };
                let (_c_box_start, c_box_end) = if c_size == 1 {
                    let mut large = [0u8; 8];
                    if file.read_exact(&mut large).is_err() {
                        break;
                    }
                    let lsize = u64::from_be_bytes(large);
                    (c_data_start + 8, c_data_start - 8 + lsize)
                } else if c_size >= 8 {
                    (c_data_start, c_data_start - 8 + c_size)
                } else {
                    break;
                };

                if c_fourcc == "mvhd" {
                    let mut mvhd_data = [0u8; 32];
                    if file.read_exact(&mut mvhd_data).is_ok() {
                        let version = mvhd_data[0];
                        if version == 0 {
                            let ts = u32::from_be_bytes([
                                mvhd_data[12],
                                mvhd_data[13],
                                mvhd_data[14],
                                mvhd_data[15],
                            ]);
                            let dur = u32::from_be_bytes([
                                mvhd_data[16],
                                mvhd_data[17],
                                mvhd_data[18],
                                mvhd_data[19],
                            ]) as u64;
                            if ts > 0 {
                                mvhd_timescale = Some(ts);
                                if dur > 0 {
                                    mvhd_duration = Some((dur / ts as u64) as u32);
                                }
                            }
                        } else if version == 1 {
                            let ts = u32::from_be_bytes([
                                mvhd_data[20],
                                mvhd_data[21],
                                mvhd_data[22],
                                mvhd_data[23],
                            ]);
                            let dur = u64::from_be_bytes([
                                mvhd_data[24],
                                mvhd_data[25],
                                mvhd_data[26],
                                mvhd_data[27],
                                mvhd_data[28],
                                mvhd_data[29],
                                mvhd_data[30],
                                mvhd_data[31],
                            ]);
                            if ts > 0 {
                                mvhd_timescale = Some(ts);
                                if dur > 0 {
                                    mvhd_duration = Some((dur / ts as u64) as u32);
                                }
                            }
                        }
                    }
                } else if c_fourcc == "mvex" {
                    let mvex_end = c_box_end;
                    while let Ok(m_cur) = file.stream_position() {
                        if m_cur >= mvex_end {
                            break;
                        }
                        let mut m_buf = [0u8; 8];
                        if file.read_exact(&mut m_buf).is_err() {
                            break;
                        }
                        let m_size =
                            u32::from_be_bytes([m_buf[0], m_buf[1], m_buf[2], m_buf[3]]) as u64;
                        let m_fourcc = match std::str::from_utf8(&m_buf[4..8]) {
                            Ok(s) => s,
                            Err(_) => break,
                        };
                        let m_data_start = match file.stream_position() {
                            Ok(pos) => pos,
                            Err(_) => break,
                        };
                        let m_box_end = if m_size == 1 {
                            let mut large = [0u8; 8];
                            if file.read_exact(&mut large).is_err() {
                                break;
                            }
                            m_data_start - 8 + u64::from_be_bytes(large)
                        } else if m_size >= 8 {
                            m_data_start - 8 + m_size
                        } else {
                            break;
                        };

                        if m_fourcc == "mehd" {
                            let mut mehd_header = [0u8; 8];
                            if file.read_exact(&mut mehd_header).is_ok() {
                                let version = mehd_header[0];
                                if version == 0 {
                                    let frag_dur = u32::from_be_bytes([
                                        mehd_header[4],
                                        mehd_header[5],
                                        mehd_header[6],
                                        mehd_header[7],
                                    ]) as u64;
                                    mehd_duration = Some(frag_dur);
                                } else {
                                    let mut mehd_rest = [0u8; 4];
                                    if file.read_exact(&mut mehd_rest).is_ok() {
                                        let frag_dur = u64::from_be_bytes([
                                            mehd_header[4],
                                            mehd_header[5],
                                            mehd_header[6],
                                            mehd_header[7],
                                            mehd_rest[0],
                                            mehd_rest[1],
                                            mehd_rest[2],
                                            mehd_rest[3],
                                        ]);
                                        mehd_duration = Some(frag_dur);
                                    }
                                }
                            }
                        }
                        let _ = file.seek(SeekFrom::Start(m_box_end));
                    }
                } else if c_fourcc == "trak" && mdhd_duration.is_none() {
                    if let Some((ts, dur)) = probe_trak_mdhd(&mut file, c_box_end) {
                        if ts > 0 && dur > 0 {
                            mdhd_duration = Some((dur / ts as u64) as u32);
                        }
                    }
                }
                let _ = file.seek(SeekFrom::Start(c_box_end));
            }
        }

        if let Err(_) = file.seek(SeekFrom::Start(box_data_end)) {
            break;
        }
        if box_data_end >= file_len {
            break;
        }
    }

    if let (Some(frag_dur), Some(ts)) = (mehd_duration, mvhd_timescale) {
        if ts > 0 && frag_dur > 0 {
            return Some((frag_dur / ts as u64) as u32);
        }
    }
    if let Some(sidx_dur) = sidx_duration {
        if sidx_dur > 0 {
            return Some(sidx_dur);
        }
    }
    if let Some(mvhd_dur) = mvhd_duration {
        if mvhd_dur > 0 {
            return Some(mvhd_dur);
        }
    }
    if let Some(mdhd_dur) = mdhd_duration {
        if mdhd_dur > 0 {
            return Some(mdhd_dur);
        }
    }

    None
}

fn probe_trak_mdhd<R: Read + Seek>(file: &mut R, trak_end: u64) -> Option<(u32, u64)> {
    while let Ok(cur_pos) = file.stream_position() {
        if cur_pos >= trak_end {
            break;
        }
        let mut buf = [0u8; 8];
        if file.read_exact(&mut buf).is_err() {
            break;
        }
        let size = u32::from_be_bytes([buf[0], buf[1], buf[2], buf[3]]) as u64;
        let fourcc = std::str::from_utf8(&buf[4..8]).ok()?;
        let box_end = cur_pos.saturating_add(size);
        if fourcc == "mdia" {
            let mdia_end = box_end;
            while let Ok(m_pos) = file.stream_position() {
                if m_pos >= mdia_end {
                    break;
                }
                let mut m_buf = [0u8; 8];
                if file.read_exact(&mut m_buf).is_err() {
                    break;
                }
                let m_size = u32::from_be_bytes([m_buf[0], m_buf[1], m_buf[2], m_buf[3]]) as u64;
                let m_fourcc = std::str::from_utf8(&m_buf[4..8]).ok()?;
                let m_box_end = m_pos.saturating_add(m_size);
                if m_fourcc == "mdhd" {
                    let mut mdhd_data = [0u8; 32];
                    if file.read_exact(&mut mdhd_data).is_ok() {
                        let version = mdhd_data[0];
                        if version == 0 {
                            let ts = u32::from_be_bytes([
                                mdhd_data[12],
                                mdhd_data[13],
                                mdhd_data[14],
                                mdhd_data[15],
                            ]);
                            let dur = u32::from_be_bytes([
                                mdhd_data[16],
                                mdhd_data[17],
                                mdhd_data[18],
                                mdhd_data[19],
                            ]) as u64;
                            return Some((ts, dur));
                        } else if version == 1 {
                            let ts = u32::from_be_bytes([
                                mdhd_data[20],
                                mdhd_data[21],
                                mdhd_data[22],
                                mdhd_data[23],
                            ]);
                            let dur = u64::from_be_bytes([
                                mdhd_data[24],
                                mdhd_data[25],
                                mdhd_data[26],
                                mdhd_data[27],
                                mdhd_data[28],
                                mdhd_data[29],
                                mdhd_data[30],
                                mdhd_data[31],
                            ]);
                            return Some((ts, dur));
                        }
                    }
                }
                let _ = file.seek(SeekFrom::Start(m_box_end));
            }
        }
        let _ = file.seek(SeekFrom::Start(box_end));
    }
    None
}

fn is_wav_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| matches!(ext.to_ascii_lowercase().as_str(), "wav" | "wave"))
        .unwrap_or(false)
}

fn is_mpeg_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| matches!(ext.to_ascii_lowercase().as_str(), "mp3" | "mpeg" | "mpga"))
        .unwrap_or(false)
}

fn is_bad_timestamp_error(error: &lofty::error::LoftyError) -> bool {
    matches!(error.kind(), lofty::error::ErrorKind::BadTimestamp(_))
}

fn read_salvaged_id3_tags(path: &Path, read_cover_art: bool) -> Result<TaggedFile, ()> {
    let file = File::open(path).map_err(|_| ())?;
    let mut reader = BufReader::new(file);
    let mut tags = Vec::new();

    if read_leading_id3_tag(&mut reader, &mut tags, read_cover_art)?.is_none() || tags.is_empty() {
        return Err(());
    }

    Ok(TaggedFile::new(
        FileType::from_path(path).unwrap_or(FileType::Mpeg),
        FileProperties::default(),
        tags,
    ))
}

fn read_salvaged_wav_tags(path: &Path, read_cover_art: bool) -> Result<TaggedFile, ()> {
    let file = File::open(path).map_err(|_| ())?;
    let mut reader = BufReader::new(file);
    let mut tags = Vec::new();

    let wav_start = match read_leading_id3_tag(&mut reader, &mut tags, read_cover_art)? {
        Some(id3_size) => id3_size,
        None => 0,
    };

    reader.seek(SeekFrom::Start(wav_start)).map_err(|_| ())?;
    tags.extend(parse_wav_chunks(&mut reader, read_cover_art)?);

    if tags.is_empty() {
        return Err(());
    }

    Ok(TaggedFile::new(
        FileType::Wav,
        FileProperties::default(),
        tags,
    ))
}

fn read_leading_id3_tag<R>(
    reader: &mut R,
    tags: &mut Vec<Tag>,
    read_cover_art: bool,
) -> Result<Option<u64>, ()>
where
    R: Read + Seek,
{
    let mut header = [0u8; 10];
    match reader.read_exact(&mut header) {
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::UnexpectedEof => {
            reader.seek(SeekFrom::Start(0)).map_err(|_| ())?;
            return Ok(None);
        }
        Err(_) => return Err(()),
    }

    let Some(id3_size) = leading_id3v2_size(&header).map(|size| size as u64) else {
        reader.seek(SeekFrom::Start(0)).map_err(|_| ())?;
        return Ok(None);
    };

    reader.seek(SeekFrom::Start(0)).map_err(|_| ())?;
    if let Some(id3_bytes) = read_chunk(reader, id3_size as usize) {
        push_id3_tag(tags, &id3_bytes, read_cover_art);
    }

    Ok(Some(id3_size))
}

fn leading_id3v2_size(bytes: &[u8]) -> Option<usize> {
    if bytes.len() < 10 || &bytes[..3] != b"ID3" {
        return None;
    }

    let size = ((bytes[6] as usize) << 21)
        | ((bytes[7] as usize) << 14)
        | ((bytes[8] as usize) << 7)
        | (bytes[9] as usize);

    Some(10 + size)
}

fn parse_wav_chunks<R>(reader: &mut R, read_cover_art: bool) -> Result<Vec<Tag>, ()>
where
    R: Read + Seek,
{
    if !has_wav_header(reader)? {
        return Ok(Vec::new());
    }

    let mut tags = Vec::new();
    loop {
        let mut chunk_header = [0u8; 8];
        match reader.read_exact(&mut chunk_header) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(_) => return Err(()),
        }

        let chunk_id = &chunk_header[..4];
        let chunk_size =
            u32::from_le_bytes(chunk_header[4..8].try_into().map_err(|_| ())?) as usize;

        match chunk_id {
            b"id3 " | b"ID3 " => {
                let Some(chunk_bytes) = read_chunk(reader, chunk_size) else {
                    break;
                };
                push_id3_tag(&mut tags, &chunk_bytes, read_cover_art);
            }
            b"LIST" => {
                let Some(chunk_bytes) = read_chunk(reader, chunk_size) else {
                    break;
                };
                if let Some(tag) = parse_riff_info_list(&chunk_bytes) {
                    tags.push(tag);
                }
            }
            _ => {
                if skip_chunk(reader, chunk_size as u64).is_err() {
                    break;
                }
            }
        }

        if chunk_size % 2 == 1 && skip_chunk(reader, 1).is_err() {
            break;
        }
    }

    Ok(tags)
}

fn read_chunk<R>(reader: &mut R, size: usize) -> Option<Vec<u8>>
where
    R: Read,
{
    let mut bytes = vec![0u8; size];
    reader.read_exact(&mut bytes).ok()?;
    Some(bytes)
}

fn prefer_leading_id3v2_text(path: &Path, tagged_file: &mut TaggedFile) {
    if tagged_file.file_type() != FileType::Mpeg {
        return;
    }

    let Ok(file) = File::open(path) else {
        return;
    };
    let Some(leading_tag) = read_leading_id3v2_text_tag(&mut BufReader::new(file)) else {
        return;
    };

    match tagged_file.tag_mut(TagType::Id3v2) {
        Some(target_tag) => copy_preferred_id3v2_text(target_tag, &leading_tag),
        None => {
            let _ = tagged_file.insert_tag(leading_tag);
        }
    }
}

fn read_leading_id3v2_text_tag<R>(reader: &mut R) -> Option<Tag>
where
    R: Read + Seek,
{
    let mut header = [0u8; 10];
    reader.read_exact(&mut header).ok()?;
    if &header[..3] != b"ID3" {
        return None;
    }

    let major = header[3];
    if !(2..=4).contains(&major) {
        return None;
    }

    let mut remaining = leading_id3v2_size(&header)?.saturating_sub(10);
    if header[5] & 0x40 != 0 {
        remaining = skip_id3v2_extended_header(reader, major, remaining)?;
    }

    let mut tag = Tag::new(TagType::Id3v2);
    let frame_header_size = if major == 2 { 6 } else { 10 };

    while remaining >= frame_header_size {
        let mut frame_header = vec![0u8; frame_header_size];
        reader.read_exact(&mut frame_header).ok()?;
        remaining = remaining.saturating_sub(frame_header_size);

        let (frame_id, frame_size) = if major == 2 {
            let id = std::str::from_utf8(&frame_header[..3]).ok()?.to_string();
            let size = ((frame_header[3] as usize) << 16)
                | ((frame_header[4] as usize) << 8)
                | frame_header[5] as usize;
            (id, size)
        } else {
            let id = std::str::from_utf8(&frame_header[..4]).ok()?.to_string();
            let size = if major == 4 {
                syncsafe_u32(&frame_header[4..8])?
            } else {
                u32::from_be_bytes(frame_header[4..8].try_into().ok()?) as usize
            };
            (id, size)
        };

        if frame_id.as_bytes().iter().all(|byte| *byte == 0) || frame_size == 0 {
            break;
        }
        if frame_size > remaining {
            break;
        }

        if let Some(key) = id3v2_text_frame_key(&frame_id) {
            let mut data = vec![0u8; frame_size];
            reader.read_exact(&mut data).ok()?;
            if let Some(text) = decode_id3v2_text_frame(&data) {
                if key == ItemKey::TrackArtist {
                    for value in text.split('\0').filter_map(clean_text) {
                        let _ = tag.push(TagItem::new(key.clone(), ItemValue::Text(value)));
                    }
                } else {
                    let _ = tag.insert_text(key, text);
                }
            }
        } else {
            reader.seek(SeekFrom::Current(frame_size as i64)).ok()?;
        }

        remaining = remaining.saturating_sub(frame_size);

        if tag.get_string(&ItemKey::TrackTitle).is_some()
            && tag.get_string(&ItemKey::TrackArtist).is_some()
            && tag.get_string(&ItemKey::AlbumTitle).is_some()
            && tag.get_string(&ItemKey::AlbumArtist).is_some()
        {
            break;
        }
    }

    let has_items = tag.items().next().is_some();
    has_items.then_some(tag)
}

fn skip_id3v2_extended_header<R>(reader: &mut R, major: u8, remaining: usize) -> Option<usize>
where
    R: Read + Seek,
{
    if remaining < 4 {
        return None;
    }

    let mut size_bytes = [0u8; 4];
    reader.read_exact(&mut size_bytes).ok()?;

    let skip_size = if major == 4 {
        syncsafe_u32(&size_bytes)?.saturating_sub(4)
    } else {
        u32::from_be_bytes(size_bytes) as usize
    };
    if skip_size > remaining.saturating_sub(4) {
        return None;
    }

    reader.seek(SeekFrom::Current(skip_size as i64)).ok()?;
    Some(remaining.saturating_sub(4 + skip_size))
}

fn syncsafe_u32(bytes: &[u8]) -> Option<usize> {
    if bytes.len() != 4 || bytes.iter().any(|byte| byte & 0x80 != 0) {
        return None;
    }

    Some(
        ((bytes[0] as usize) << 21)
            | ((bytes[1] as usize) << 14)
            | ((bytes[2] as usize) << 7)
            | bytes[3] as usize,
    )
}

fn id3v2_text_frame_key(frame_id: &str) -> Option<ItemKey> {
    match frame_id {
        "TIT2" | "TT2" => Some(ItemKey::TrackTitle),
        "TPE1" | "TP1" => Some(ItemKey::TrackArtist),
        "TALB" | "TAL" => Some(ItemKey::AlbumTitle),
        "TPE2" | "TP2" => Some(ItemKey::AlbumArtist),
        _ => None,
    }
}

fn decode_id3v2_text_frame(data: &[u8]) -> Option<String> {
    let (encoding, text_bytes) = data.split_first()?;
    let decoded = match encoding {
        0 => text_bytes.iter().map(|byte| char::from(*byte)).collect(),
        1 => decode_utf16_with_bom(text_bytes)?,
        2 => decode_utf16_be(text_bytes)?,
        3 => std::str::from_utf8(text_bytes).ok()?.to_string(),
        _ => return None,
    };

    clean_text(decoded.trim_matches('\0'))
}

fn decode_utf16_with_bom(bytes: &[u8]) -> Option<String> {
    if bytes.starts_with(&[0xFE, 0xFF]) {
        decode_utf16_be(&bytes[2..])
    } else if bytes.starts_with(&[0xFF, 0xFE]) {
        decode_utf16_le(&bytes[2..])
    } else {
        decode_utf16_le(bytes)
    }
}

fn decode_utf16_le(bytes: &[u8]) -> Option<String> {
    if bytes.len() % 2 != 0 {
        return None;
    }

    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
        .collect();
    String::from_utf16(&units).ok()
}

fn decode_utf16_be(bytes: &[u8]) -> Option<String> {
    if bytes.len() % 2 != 0 {
        return None;
    }

    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|chunk| u16::from_be_bytes([chunk[0], chunk[1]]))
        .collect();
    String::from_utf16(&units).ok()
}

fn copy_preferred_id3v2_text(target_tag: &mut Tag, leading_tag: &Tag) {
    const KEYS: &[ItemKey] = &[
        ItemKey::TrackTitle,
        ItemKey::TrackArtist,
        ItemKey::AlbumTitle,
        ItemKey::AlbumArtist,
    ];

    for key in KEYS {
        if *key == ItemKey::TrackArtist {
            let leading_values = leading_tag.get_strings(key).collect::<Vec<_>>();
            if !leading_values.is_empty()
                && (leading_values.len() > 1 || target_tag.get_strings(key).count() <= 1)
            {
                target_tag.remove_key(key);
                for value in leading_values {
                    let _ = target_tag
                        .push(TagItem::new(key.clone(), ItemValue::Text(value.to_owned())));
                }
            }
            continue;
        }
        if let Some(value) = leading_tag.get_string(key).and_then(clean_text) {
            let _ = target_tag.insert_text(key.clone(), value);
        }
    }
}

fn skip_chunk<R>(reader: &mut R, size: u64) -> Result<(), ()>
where
    R: Seek,
{
    reader
        .seek(SeekFrom::Current(size as i64))
        .map(|_| ())
        .map_err(|_| ())
}

fn has_wav_header<R>(reader: &mut R) -> Result<bool, ()>
where
    R: Read,
{
    let mut header = [0u8; 12];
    match reader.read_exact(&mut header) {
        Ok(()) => Ok(&header[..4] == b"RIFF" && &header[8..12] == b"WAVE"),
        Err(err) if err.kind() == std::io::ErrorKind::UnexpectedEof => Ok(false),
        Err(_) => Err(()),
    }
}

fn push_id3_tag(tags: &mut Vec<Tag>, bytes: &[u8], read_cover_art: bool) {
    if let Ok(tag) = id3::Tag::read_from2(Cursor::new(bytes)) {
        tags.push(lofty_tag_from_id3(tag, read_cover_art));
    }
}

fn parse_riff_info_list(bytes: &[u8]) -> Option<Tag> {
    if bytes.len() < 4 || &bytes[..4] != b"INFO" {
        return None;
    }

    let mut tag = Tag::new(TagType::RiffInfo);
    let mut offset = 4usize;

    while offset + 8 <= bytes.len() {
        let key = &bytes[offset..offset + 4];
        let item_size = u32::from_le_bytes(bytes[offset + 4..offset + 8].try_into().ok()?) as usize;
        let data_start = offset + 8;
        let data_end = data_start.saturating_add(item_size);

        if data_end > bytes.len() {
            break;
        }

        if let Some(value) = decode_riff_info_text(&bytes[data_start..data_end]) {
            let key = String::from_utf8_lossy(key);
            let _ = tag.insert(TagItem::new(
                ItemKey::from_key(TagType::RiffInfo, &key),
                ItemValue::Text(value),
            ));
        }

        offset = offset.saturating_add(8 + item_size + (item_size % 2));
    }

    let has_items = tag.items().next().is_some();
    has_items.then_some(tag)
}

fn decode_riff_info_text(raw: &[u8]) -> Option<String> {
    let raw = raw
        .split(|byte| *byte == 0)
        .next()
        .unwrap_or(raw)
        .trim_ascii();

    if raw.is_empty() {
        return None;
    }

    if raw.len() >= 2 && raw.len() % 2 == 0 {
        let units: Vec<u16> = raw
            .chunks_exact(2)
            .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
            .collect();

        if let Ok(decoded) = String::from_utf16(&units) {
            if let Some(text) = clean_text(&decoded) {
                return Some(text);
            }
        }
    }

    if let Ok(decoded) = std::str::from_utf8(raw) {
        if let Some(text) = clean_text(decoded) {
            return Some(text);
        }
    }

    let (decoded, _, _) = encoding_rs::GBK.decode(raw);
    clean_text(&decoded)
}

fn lofty_tag_from_id3(id3_tag: id3::Tag, read_cover_art: bool) -> Tag {
    let mut lofty_tag = Tag::new(TagType::Id3v2);

    insert_optional_text(&mut lofty_tag, ItemKey::TrackTitle, id3_tag.title());
    insert_optional_text(&mut lofty_tag, ItemKey::TrackArtist, id3_tag.artist());
    insert_optional_text(&mut lofty_tag, ItemKey::AlbumTitle, id3_tag.album());
    insert_optional_text(&mut lofty_tag, ItemKey::AlbumArtist, id3_tag.album_artist());
    for value in id3_tag.extended_texts() {
        if value.description.eq_ignore_ascii_case("ARTISTS") {
            lofty_tag.push_unchecked(TagItem::new(
                ItemKey::Unknown(value.description.clone()),
                ItemValue::Text(value.value.clone()),
            ));
        }
    }
    insert_optional_text(
        &mut lofty_tag,
        ItemKey::RecordingDate,
        id3_tag.year().map(|value| value.to_string()).as_deref(),
    );
    insert_optional_text(
        &mut lofty_tag,
        ItemKey::TrackNumber,
        id3_tag.track().map(|value| value.to_string()).as_deref(),
    );
    insert_optional_text(
        &mut lofty_tag,
        ItemKey::DiscNumber,
        id3_tag.disc().map(|value| value.to_string()).as_deref(),
    );

    for comment in id3_tag.comments() {
        let Some(text) = clean_text(&comment.text) else {
            continue;
        };
        let _ = lofty_tag.insert(TagItem::new(ItemKey::Comment, ItemValue::Text(text)));
    }

    for lyrics in id3_tag.lyrics() {
        let Some(text) = clean_text(&lyrics.text) else {
            continue;
        };
        let _ = lofty_tag.insert(TagItem::new(ItemKey::Lyrics, ItemValue::Text(text)));
    }

    if read_cover_art {
        for picture in id3_tag.pictures() {
            lofty_tag.push_picture(Picture::new_unchecked(
                PictureType::from_u8(u8::from(picture.picture_type)),
                Some(MimeType::from_str(&picture.mime_type)),
                clean_text(&picture.description),
                picture.data.clone(),
            ));
        }
    }

    lofty_tag
}

fn insert_optional_text(tag: &mut Tag, key: ItemKey, value: Option<&str>) {
    if let Some(value) = value.and_then(clean_text) {
        let _ = tag.insert_text(key, value);
    }
}

fn ordered_tags<'a, T>(tagged_file: &'a T) -> Vec<&'a Tag>
where
    T: TaggedFileExt + ?Sized,
{
    let mut tags = Vec::new();

    push_unique_tag(&mut tags, tagged_file.tag(TagType::Id3v2));
    push_unique_tag(&mut tags, tagged_file.primary_tag());
    push_unique_tag(&mut tags, tagged_file.tag(TagType::RiffInfo));

    for tag in tagged_file.tags() {
        push_unique_tag(&mut tags, Some(tag));
    }

    tags
}

fn push_unique_tag<'a>(tags: &mut Vec<&'a Tag>, candidate: Option<&'a Tag>) {
    let Some(candidate) = candidate else {
        return;
    };

    if !tags
        .iter()
        .any(|existing| std::ptr::eq(*existing, candidate))
    {
        tags.push(candidate);
    }
}

fn read_title(tag: &Tag) -> Option<String> {
    tag.title()
        .as_deref()
        .and_then(clean_text)
        .or_else(|| read_tag_text(tag, &[ItemKey::TrackTitle], &["TITLE", "INAM"]))
}

fn read_artist(tag: &Tag) -> Option<String> {
    tag.artist().as_deref().and_then(clean_text).or_else(|| {
        read_tag_text(
            tag,
            &[
                ItemKey::TrackArtist,
                ItemKey::AlbumArtist,
                ItemKey::Performer,
                ItemKey::Composer,
            ],
            &["ARTIST", "IART", "AUTHOR"],
        )
    })
}

const ARTIST_CREDIT_TAGS: &[&str] = &["ARTISTS", "TXXX:ARTISTS", "----:com.apple.iTunes:ARTISTS"];

pub(super) fn clear_explicit_artist_credits(tag: &mut Tag) {
    tag.retain(|item| !is_credit_tag(item.key(), ARTIST_CREDIT_TAGS));
}

fn read_album(tag: &Tag) -> Option<String> {
    tag.album().as_deref().and_then(clean_text).or_else(|| {
        read_tag_text(
            tag,
            &[ItemKey::AlbumTitle, ItemKey::OriginalAlbumTitle],
            &["ALBUM", "IPRD"],
        )
    })
}

fn read_album_artist(tag: &Tag) -> Option<String> {
    let values = read_credit_values(
        tag,
        Some(&ItemKey::AlbumArtist),
        &["ALBUMARTIST", "ALBUM ARTIST", "TPE2"],
    );
    let values = if values.is_empty() {
        read_credit_values(
            tag,
            None,
            &[
                "ALBUMARTISTS",
                "ALBUM ARTISTS",
                "TXXX:ALBUMARTISTS",
                "TXXX:ALBUM ARTISTS",
                "----:com.apple.iTunes:ALBUMARTISTS",
            ],
        )
    } else {
        values
    };
    (!values.is_empty()).then(|| values.join(" / "))
}

fn read_credit_values(tag: &Tag, key: Option<&ItemKey>, aliases: &[&str]) -> Vec<String> {
    tag.items()
        .filter(|item| key == Some(item.key()) || is_credit_tag(item.key(), aliases))
        .filter_map(|item| item.value().text())
        .flat_map(|text| text.split('\0'))
        .filter_map(clean_text)
        .collect()
}

fn is_credit_tag(key: &ItemKey, aliases: &[&str]) -> bool {
    matches!(key, ItemKey::Unknown(raw) if aliases.iter().any(|alias| raw.eq_ignore_ascii_case(alias)))
}

fn read_tag_text(tag: &Tag, keys: &[ItemKey], unknown_keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(text) = tag.get_string(key).and_then(clean_text) {
            return Some(text);
        }
    }

    tag.items().find_map(|item| match item.key() {
        ItemKey::Unknown(key)
            if unknown_keys
                .iter()
                .any(|candidate| key.eq_ignore_ascii_case(candidate)) =>
        {
            item_text(item)
        }
        _ => None,
    })
}

fn item_text(item: &TagItem) -> Option<String> {
    item.value()
        .text()
        .or_else(|| item.value().locator())
        .and_then(clean_text)
}

fn clean_text(value: &str) -> Option<String> {
    let trimmed = value.trim_matches('\0').trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn looks_like_lyrics_key(raw_key: &str) -> bool {
    matches!(
        raw_key.to_ascii_uppercase().as_str(),
        "LYRICS" | "LYRIC" | "LRC" | "KLYRIC" | "UNSYNCEDLYRICS" | "SYNCEDLYRICS"
    )
}

fn looks_like_lyrics_description(description: &str) -> bool {
    let normalized = description.trim().to_ascii_uppercase();
    !normalized.is_empty() && (normalized.contains("LYRIC") || normalized.contains("LRC"))
}

fn seems_like_lyrics_text(text: &str) -> bool {
    contains_lrc_timestamp(text) || text.lines().filter(|line| !line.trim().is_empty()).count() >= 2
}

#[cfg(test)]
mod tests {
    use super::{
        extract_detail_metadata, extract_embedded_lyrics, extract_text_metadata,
        find_embedded_picture, read_tagged_file_from_path, read_tagged_file_from_path_for_scan,
    };
    use id3::frame::{Frame, Picture as Id3Picture, PictureType as Id3PictureType};
    use id3::TagLike;
    use id3::Version;
    use lofty::file::{FileType, TaggedFile, TaggedFileExt};
    use lofty::picture::{MimeType, Picture, PictureType};
    use lofty::probe::Probe;
    use lofty::properties::FileProperties;
    use lofty::tag::{ItemKey, ItemValue, Tag, TagItem, TagType};
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_tagged_file(tags: Vec<Tag>) -> TaggedFile {
        TaggedFile::new(FileType::Wav, FileProperties::default(), tags)
    }

    fn minimal_wav_bytes() -> Vec<u8> {
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&38u32.to_le_bytes());
        wav.extend_from_slice(b"WAVE");
        wav.extend_from_slice(b"fmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&44_100u32.to_le_bytes());
        wav.extend_from_slice(&88_200u32.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&2u32.to_le_bytes());
        wav.extend_from_slice(&[0, 0]);
        wav
    }

    fn create_id3_prefixed_wav_bytes(with_picture: bool) -> Vec<u8> {
        let mut id3_tag = id3::Tag::new();
        id3_tag.set_title("Fallback WAV");

        if with_picture {
            id3_tag.add_frame(Id3Picture {
                mime_type: "image/png".to_string(),
                picture_type: Id3PictureType::CoverFront,
                description: "front".to_string(),
                data: vec![137, 80, 78, 71],
            });
        }

        let mut bytes = Vec::new();
        id3_tag
            .write_to(&mut bytes, Version::Id3v24)
            .expect("id3 tag should serialize");
        bytes.extend_from_slice(&minimal_wav_bytes());
        bytes
    }

    fn create_mp3_with_id3v2_and_gbk_id3v1_bytes() -> Vec<u8> {
        let mut id3_tag = id3::Tag::new();
        id3_tag.set_title("爱琴海");
        id3_tag.set_artist("周杰伦");
        id3_tag.set_album("太阳之子");

        let mut bytes = Vec::new();
        id3_tag
            .write_to(&mut bytes, Version::Id3v23)
            .expect("id3v2 tag should serialize");

        bytes.extend_from_slice(&[0xFF, 0xFB, 0x90, 0x64]);
        bytes.extend(std::iter::repeat(0).take(413));

        let mut id3v1 = [0u8; 128];
        id3v1[..3].copy_from_slice(b"TAG");
        id3v1[3..9].copy_from_slice(&[0xB0, 0xAE, 0xC7, 0xD9, 0xBA, 0xA3]);
        id3v1[33..39].copy_from_slice(&[0xD6, 0xDC, 0xBD, 0xDC, 0xC2, 0xD7]);
        id3v1[63..71].copy_from_slice(&[0xCC, 0xAB, 0xD1, 0xF4, 0xD6, 0xAE, 0xD7, 0xD3]);
        bytes.extend_from_slice(&id3v1);

        bytes
    }

    fn create_mp3_with_non_ascii_id3_timestamp_bytes() -> Vec<u8> {
        let mut id3_tag = id3::Tag::new();
        id3_tag.set_title("Timestamp Demo");
        id3_tag.set_artist("Artist");
        id3_tag.add_frame(Frame::text("TDRC", "２０２４"));

        let mut bytes = Vec::new();
        id3_tag
            .write_to(&mut bytes, Version::Id3v24)
            .expect("id3v2 tag should serialize");
        bytes.extend_from_slice(&[0xFF, 0xFB, 0x90, 0x64]);
        bytes.extend(std::iter::repeat(0).take(413));

        bytes
    }

    #[test]
    fn prefers_id3v2_text_over_riff_info() {
        let mut riff = Tag::new(TagType::RiffInfo);
        riff.insert_text(ItemKey::TrackTitle, "RIFF Title".to_string());
        riff.insert_text(ItemKey::TrackArtist, "RIFF Artist".to_string());
        riff.insert_text(ItemKey::AlbumTitle, "RIFF Album".to_string());

        let mut id3 = Tag::new(TagType::Id3v2);
        id3.insert_text(ItemKey::TrackTitle, "ID3 Title".to_string());
        id3.insert_text(ItemKey::TrackArtist, "ID3 Artist".to_string());
        id3.insert_text(ItemKey::AlbumTitle, "ID3 Album".to_string());

        let metadata = extract_text_metadata(&make_tagged_file(vec![riff, id3]));

        assert_eq!(metadata.title.as_deref(), Some("ID3 Title"));
        assert_eq!(metadata.artist.as_deref(), Some("ID3 Artist"));
        assert_eq!(metadata.album.as_deref(), Some("ID3 Album"));
    }

    #[test]
    fn falls_back_to_riff_info_text() {
        let mut riff = Tag::new(TagType::RiffInfo);
        riff.insert_text(ItemKey::TrackTitle, "Wave Title".to_string());
        riff.insert_text(ItemKey::TrackArtist, "Wave Artist".to_string());
        riff.insert_text(ItemKey::AlbumTitle, "Wave Album".to_string());

        let metadata = extract_text_metadata(&make_tagged_file(vec![riff]));

        assert_eq!(metadata.title.as_deref(), Some("Wave Title"));
        assert_eq!(metadata.artist.as_deref(), Some("Wave Artist"));
        assert_eq!(metadata.album.as_deref(), Some("Wave Album"));
    }

    #[test]
    fn extracts_lyrics_from_comment_when_it_contains_lrc() {
        let mut id3 = Tag::new(TagType::Id3v2);
        id3.insert(TagItem::new(
            ItemKey::Comment,
            ItemValue::Text("[00:01.00]line one\n[00:02.00]line two".to_string()),
        ));

        let lyrics = extract_embedded_lyrics(&make_tagged_file(vec![id3]));

        assert_eq!(
            lyrics.as_deref(),
            Some("[00:01.00]line one\n[00:02.00]line two")
        );
    }

    #[test]
    fn extracts_track_and_disc_numbers_from_detail_metadata() {
        let mut id3 = Tag::new(TagType::Id3v2);
        id3.insert_text(ItemKey::TrackNumber, "7".to_string());
        id3.insert_text(ItemKey::DiscNumber, "2".to_string());

        let metadata = extract_detail_metadata(&make_tagged_file(vec![id3]));

        assert_eq!(metadata.track_number.as_deref(), Some("7"));
        assert_eq!(metadata.disc_number.as_deref(), Some("2"));
    }

    #[test]
    fn prefers_front_cover_picture() {
        let mut id3 = Tag::new(TagType::Id3v2);
        id3.push_picture(Picture::new_unchecked(
            PictureType::CoverBack,
            Some(MimeType::Jpeg),
            None,
            vec![1, 2, 3],
        ));

        let mut riff = Tag::new(TagType::RiffInfo);
        riff.push_picture(Picture::new_unchecked(
            PictureType::CoverFront,
            Some(MimeType::Png),
            None,
            vec![4, 5, 6],
        ));

        let tagged_file = make_tagged_file(vec![id3, riff]);
        let picture = find_embedded_picture(&tagged_file).expect("picture should exist");

        assert_eq!(picture.pic_type(), PictureType::CoverFront);
        assert_eq!(picture.data(), &[4, 5, 6]);
    }

    #[test]
    fn reads_wav_with_leading_id3v2_header_via_fallback() {
        let temp_name = format!(
            "lycia_id3_prefixed_{}.wav",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let temp_path = std::env::temp_dir().join(temp_name);

        fs::write(&temp_path, create_id3_prefixed_wav_bytes(false))
            .expect("temp wav should be written");

        let extension_only = Probe::open(&temp_path).expect("probe should open").read();
        assert!(extension_only.is_err());

        let tagged_file =
            read_tagged_file_from_path(&temp_path).expect("fallback parser should read the wav");
        assert_eq!(tagged_file.file_type(), FileType::Wav);

        let _ = fs::remove_file(temp_path);
    }

    #[test]
    fn mp3_text_prefers_id3v2_over_id3v1_tail() {
        let temp_name = format!(
            "lycia_id3v2_priority_{}.mp3",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let temp_path = std::env::temp_dir().join(temp_name);

        fs::write(&temp_path, create_mp3_with_id3v2_and_gbk_id3v1_bytes())
            .expect("temp mp3 should be written");

        let tagged_file =
            read_tagged_file_from_path_for_scan(&temp_path).expect("mp3 tags should be read");
        let metadata = extract_text_metadata(&tagged_file);

        assert_eq!(metadata.title.as_deref(), Some("爱琴海"));
        assert_eq!(metadata.artist.as_deref(), Some("周杰伦"));
        assert_eq!(metadata.album.as_deref(), Some("太阳之子"));

        let _ = fs::remove_file(temp_path);
    }

    #[test]
    fn reads_mp3_text_when_id3_timestamp_contains_non_ascii_characters() {
        let temp_name = format!(
            "lycia_bad_timestamp_{}.mp3",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let temp_path = std::env::temp_dir().join(temp_name);

        fs::write(&temp_path, create_mp3_with_non_ascii_id3_timestamp_bytes())
            .expect("temp mp3 should be written");

        let tagged_file = read_tagged_file_from_path_for_scan(&temp_path)
            .expect("fallback parser should ignore the invalid timestamp frame");
        let metadata = extract_text_metadata(&tagged_file);

        assert_eq!(metadata.title.as_deref(), Some("Timestamp Demo"));
        assert_eq!(metadata.artist.as_deref(), Some("Artist"));

        let _ = fs::remove_file(temp_path);
    }

    #[test]
    fn scan_reader_skips_cover_art_for_wav_fallback() {
        let temp_name = format!(
            "lycia_id3_prefixed_cover_{}.wav",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let temp_path = std::env::temp_dir().join(temp_name);

        fs::write(&temp_path, create_id3_prefixed_wav_bytes(true))
            .expect("temp wav should be written");

        let full_tagged_file =
            read_tagged_file_from_path(&temp_path).expect("full parser should retain pictures");
        let scan_tagged_file = read_tagged_file_from_path_for_scan(&temp_path)
            .expect("scan parser should still read text tags");

        assert!(find_embedded_picture(&full_tagged_file).is_some());
        assert!(find_embedded_picture(&scan_tagged_file).is_none());

        let _ = fs::remove_file(temp_path);
    }

    fn make_mp4_box(fourcc: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let size = (8 + payload.len()) as u32;
        let mut b = size.to_be_bytes().to_vec();
        b.extend_from_slice(fourcc);
        b.extend_from_slice(payload);
        b
    }

    #[test]
    fn test_probe_mp4_duration_mehd() {
        let ftyp = make_mp4_box(b"ftyp", b"M4A \0\0\0\0M4A mp42isom");

        // mvhd with timescale 1000, duration 0
        let mut mvhd_payload = vec![0u8; 100];
        mvhd_payload[12..16].copy_from_slice(&1000u32.to_be_bytes()); // timescale 1000
        mvhd_payload[16..20].copy_from_slice(&0u32.to_be_bytes()); // duration 0
        let mvhd = make_mp4_box(b"mvhd", &mvhd_payload);

        // mehd with fragment_duration 306000
        let mut mehd_payload = vec![0u8; 8];
        mehd_payload[4..8].copy_from_slice(&306_000u32.to_be_bytes());
        let mehd = make_mp4_box(b"mehd", &mehd_payload);
        let mvex = make_mp4_box(b"mvex", &mehd);

        let moov_payload = [&mvhd[..], &mvex[..]].concat();
        let moov = make_mp4_box(b"moov", &moov_payload);

        let file_bytes = [&ftyp[..], &moov[..]].concat();
        let temp_path = std::env::temp_dir().join(format!("test_mp4_mehd_{}.m4a", std::process::id()));
        fs::write(&temp_path, file_bytes).unwrap();

        let dur = super::probe_mp4_duration(&temp_path);
        assert_eq!(dur, Some(306));

        let _ = fs::remove_file(temp_path);
    }

    #[test]
    fn test_probe_mp4_duration_mvhd() {
        let ftyp = make_mp4_box(b"ftyp", b"M4A \0\0\0\0M4A mp42isom");

        // mvhd with timescale 1000, duration 229000 -> 229s
        let mut mvhd_payload = vec![0u8; 100];
        mvhd_payload[12..16].copy_from_slice(&1000u32.to_be_bytes());
        mvhd_payload[16..20].copy_from_slice(&229_000u32.to_be_bytes());
        let mvhd = make_mp4_box(b"mvhd", &mvhd_payload);
        let moov = make_mp4_box(b"moov", &mvhd);

        let file_bytes = [&ftyp[..], &moov[..]].concat();
        let temp_path = std::env::temp_dir().join(format!("test_mp4_mvhd_{}.m4a", std::process::id()));
        fs::write(&temp_path, file_bytes).unwrap();

        let dur = super::probe_mp4_duration(&temp_path);
        assert_eq!(dur, Some(229));

        let _ = fs::remove_file(temp_path);
    }

    #[test]
    fn test_probe_mp4_duration_sidx() {
        let ftyp = make_mp4_box(b"ftyp", b"M4A \0\0\0\0M4A mp42isom");

        // sidx with timescale 1000, 2 subsegments of duration 50000 each = 100000 / 1000 = 100s
        let mut sidx_payload = vec![0u8; 24 + 24];
        sidx_payload[4..8].copy_from_slice(&1000u32.to_be_bytes()); // timescale
        sidx_payload[22..24].copy_from_slice(&2u16.to_be_bytes()); // ref_count = 2
        // ref 1 duration at offset 24 + 4 = 28
        sidx_payload[28..32].copy_from_slice(&50_000u32.to_be_bytes());
        // ref 2 duration at offset 24 + 12 + 4 = 40
        sidx_payload[40..44].copy_from_slice(&50_000u32.to_be_bytes());
        let sidx = make_mp4_box(b"sidx", &sidx_payload);

        let file_bytes = [&ftyp[..], &sidx[..]].concat();
        let temp_path = std::env::temp_dir().join(format!("test_mp4_sidx_{}.m4a", std::process::id()));
        fs::write(&temp_path, file_bytes).unwrap();

        let dur = super::probe_mp4_duration(&temp_path);
        assert_eq!(dur, Some(100));

        let _ = fs::remove_file(temp_path);
    }

    #[test]
    fn test_find_ftyp_offset_with_prepended_id3() {
        let mut id3_data = vec![
            b'I', b'D', b'3', 3, 0, 0,
            0, 0, 0, 10,
        ];
        id3_data.extend_from_slice(&[0u8; 10]); // total 20 bytes ID3
        let ftyp = make_mp4_box(b"ftyp", b"M4A \0\0\0\0M4A mp42isom");
        id3_data.extend_from_slice(&ftyp);

        let mut cursor = std::io::Cursor::new(id3_data);
        let offset = super::find_ftyp_offset(&mut cursor);
        assert_eq!(offset, Ok(20));
    }

    #[test]
    fn test_user_reported_m4a_file_if_present() {
        let dir = std::path::Path::new(r"C:\Users\lover\Desktop\test");
        if !dir.exists() {
            return;
        }
        let mut target_file = None;
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.contains("ChouCho") && name.ends_with(".m4a") {
                    target_file = Some(entry.path());
                    break;
                }
            }
        }

        let p = match target_file {
            Some(p) => p,
            None => return,
        };

        let dur = super::probe_mp4_duration(&p);
        assert_eq!(dur, Some(306));

        let song = crate::music::scanner::parse_song_from_file(&p, &p.to_string_lossy(), "m4a").expect("song should be parsed");
        assert_eq!(song.duration, 306);
        assert!(song.title.contains("灰色のサーガ"));
        assert!(song.album.contains("魔女之旅"));

        let file = std::fs::File::open(&p).expect("file should be opened");
        let res = crate::player::decoder_thread::create_prefetch_source(file, None, std::time::Duration::ZERO, None);
        assert!(res.is_ok(), "decoder should be created successfully");
    }
}
