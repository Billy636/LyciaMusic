use super::{graphics::*, model::*};
use image::{imageops, RgbaImage};
use std::collections::HashMap;
use tauri::Manager;
use windows::{
    core::Result,
    Win32::{
        Foundation::HWND,
        Graphics::{
            DirectComposition::{IDCompositionEffectGroup, IDCompositionSurface},
            DirectWrite::*,
        },
    },
};

struct Art {
    source: String,
    cover: Option<RgbaImage>,
    blur: Option<RgbaImage>,
}

fn premultiply(mut img: RgbaImage) -> RgbaImage {
    for p in img.pixels_mut() {
        let [r, g, b, a] = p.0;
        let mul = |c: u8| (c as u16 * a as u16 / 255) as u8;
        p.0 = [mul(b), mul(g), mul(r), a];
    }
    img
}
impl Art {
    fn load(source: &str) -> Self {
        let img = if source.is_empty() {
            None
        } else {
            image::open(source).ok()
        };
        let cover = img.as_ref().map(|img| {
            premultiply(
                img.resize_to_fill(96, 96, imageops::FilterType::Triangle)
                    .to_rgba8(),
            )
        });
        let blur =
            img.map(|img| premultiply(imageops::blur(&img.thumbnail(40, 40).to_rgba8(), 6.)));
        Self {
            source: source.into(),
            cover,
            blur,
        }
    }
}

#[derive(Default)]
struct SurfaceCache(Option<(u32, i32, u32, IDCompositionSurface)>);
impl SurfaceCache {
    unsafe fn get(
        &mut self,
        g: &Graphics,
        width: f32,
        height: i32,
    ) -> Result<&IDCompositionSurface> {
        let key = (width.to_bits(), height, g.scale.to_bits());
        if self
            .0
            .as_ref()
            .is_none_or(|(w, h, z, _)| (*w, *h, *z) != key)
        {
            self.0 = Some((key.0, key.1, key.2, g.surface(width, height as f32)?));
        }
        Ok(&self.0.as_ref().unwrap().3)
    }
}

pub struct Renderer {
    pub previous: Option<(usize, f64)>,
    cover: Option<(u32, IDCompositionSurface)>,
    art: Art,
    background: Option<(String, IDCompositionSurface)>,
    background_layer: Visual,
    background_opacity: IDCompositionEffectGroup,
    background_fade: IDCompositionEffectGroup,
    hide_delay: u32,
    content: Visual,
    base: SurfaceCache,
    panel: SurfaceCache,
    pub songs: HashMap<String, crate::music::LibrarySong>,
    gfx: Graphics,
}
impl Renderer {
    pub unsafe fn new(hwnd: HWND) -> Result<Self> {
        let gfx = Graphics::new(hwnd)?;
        let s = gfx.surface(2., 2.)?;
        gfx.paint(&s, |_| Ok(()))?;
        // With no reference visual, AddVisual(..., true, None) inserts at the
        // bottom. Explicitly place the controls above the whole background.
        let backdrop = gfx.group(&gfx.root, 0., 0.)?;
        let content = gfx.device.CreateVisual()?;
        gfx.root.AddVisual(&content, true, &backdrop)?;

        // Adjusting the slider must not restart an idle fade, or vice versa.
        let background_fade = gfx.device.CreateEffectGroup()?;
        backdrop.SetEffect(&background_fade)?;
        let background_layer = gfx.group(&backdrop, 0., 0.)?;
        let background_opacity = gfx.device.CreateEffectGroup()?;
        background_layer.SetEffect(&background_opacity)?;
        Ok(Self {
            background_layer,
            background_opacity,
            background_fade,
            hide_delay: 0,
            content,
            gfx,
            previous: None,
            cover: None,
            art: Art::load(""),
            background: None,
            base: SurfaceCache::default(),
            panel: SurfaceCache::default(),
            songs: HashMap::new(),
        })
    }
    pub fn load_queue(&mut self, app: &tauri::AppHandle, ui: &Ui) {
        if ui.panel != Some(Panel::Queue) {
            return;
        }
        let missing: Vec<_> = ui
            .queue
            .iter()
            .skip(ui.scroll)
            .take(14)
            .filter(|path| !self.songs.contains_key(*path))
            .cloned()
            .collect();
        if missing.is_empty() {
            return;
        }
        if self.songs.len() > 128 {
            self.songs.clear()
        }
        let db = app.state::<crate::database::DbState>();
        if let Ok(conn) = db.conn.try_lock() {
            if let Ok(rows) = crate::music::library::load_library_songs_by_paths(&conn, &missing) {
                for row in rows {
                    self.songs.insert(row.path.clone(), row);
                }
            }
        };
    }
    // Keep the same visual and animation across lyric redraws and cover changes.
    // DirectComposition owns both the idle delay and the 200 ms fade.
    pub unsafe fn set_background_delay(&mut self, seconds: u32) -> Result<()> {
        if self.hide_delay == seconds {
            return Ok(());
        }
        if seconds == 0 {
            self.background_fade.SetOpacity2(1.)?;
        } else {
            let animation = self.gfx.device.CreateAnimation()?;
            let delay = f64::from(seconds);
            animation.AddCubic(0., 1., 0., 0., 0.)?;
            animation.AddCubic(delay, 1., -5., 0., 0.)?;
            animation.End(delay + 0.2, 0.)?;
            self.background_fade.SetOpacity(&animation)?;
        }
        self.hide_delay = seconds;
        Ok(())
    }
    pub unsafe fn suspend(&mut self) -> Result<()> {
        self.previous = None;
        self.set_background_delay(0)?;
        self.content.RemoveAllVisuals()?;
        self.gfx.device.Commit()
    }
    pub unsafe fn draw(&mut self, ui: &Ui) -> Result<()> {
        let s = &ui.state;
        self.gfx.scale = ui.content_scale();
        let width = ui.content_width();
        let height = (ui.bar_height_px() + ui.panel_height_px()) as f32 / self.gfx.scale;
        let g = &mut self.gfx;
        self.content.RemoveAllVisuals()?;
        let radius = match s.frame_shape.as_str() {
            "square" => 0.,
            "pill" if ui.panel.is_none() => height / 2.,
            "pill" => 22.,
            _ => 16.,
        };
        g.clip(&g.root, width, height, radius)?;
        if self.art.source != s.cover_url {
            self.art = Art::load(&s.cover_url);
            self.background = None;
            self.cover = None;
        }
        self.background_opacity
            .SetOpacity2(s.background_opacity.clamp(0., 100.) / 100.)?;
        let key = format!(
            "{width}:{height}:{}:{}:{}",
            g.scale, s.background_mode, s.background_color
        );
        if self.background.as_ref().is_none_or(|b| b.0 != key) {
            let surface = g.surface(width, height)?;
            g.paint(&surface, |c| {
                if s.background_mode == "color" {
                    c.fill(0., 0., width, height, 0., color(&s.background_color, 1.));
                } else {
                    c.fill(0., 0., width, height, 0., color("252633", 1.));
                    if let Some(img) = &self.art.blur {
                        c.image(img, width, height, 1.)?;
                    }
                    c.fill(0., 0., width, height, 0., color("080912", 0.42));
                }
                Ok(())
            })?;
            self.background_layer.SetContent(&surface)?;
            self.background = Some((key, surface));
        }
        // Only the fill and the frame follow taskbar height. Keep the artwork,
        // controls and both lyric rows aligned on the same vertical center.
        let root = &g.group(&self.content, 0., 0.)?;
        root.SetOffsetY2(ui.content_top_px())?;
        let text = color(&s.text_color, 1.);
        let mut dim = text;
        dim.a = 0.65;
        let mut soft = text;
        soft.a = 0.12;
        let cover = if let Some(img) = &self.art.cover {
            if self.cover.as_ref().is_none_or(|c| c.0 != g.scale.to_bits()) {
                let surf = g.surface(32., 32.)?;
                g.paint(&surf, |c| c.image(img, 32., 32., 1.))?;
                self.cover = Some((g.scale.to_bits(), surf));
            }
            let v = g.group(root, 6., 6.)?;
            v.SetContent(&self.cover.as_ref().unwrap().1)?;
            v
        } else {
            g.layer(root, 6., 6., 32., 32., |c| {
                c.fill(0., 0., 32., 32., 0., soft);
                c.label("♫", 0., 0., 32., 32., 17., text, true)
            })?
        };
        let circle = s.cover_shape == "circle";
        if s.cover_shape != "square" {
            g.clip(&cover, 32., 32., if circle { 16. } else { 10. })?;
        }
        if circle && s.cover_rotate {
            g.rotate(&cover, ui.rotation, s.clock.is_playing)?;
        }
        let surface = self.base.get(g, width, BAR)?;
        let title = s
            .current_song
            .as_ref()
            .map(|t| t.title.as_str())
            .unwrap_or("Lycia Player");
        let active = ui.active_row();
        let area = width - 58.;
        let single = s.content_mode == "lyrics-only";
        let show_title = s.content_mode == "title-lyrics";
        let current = ui.cue.map(|i| &s.parsed_lyrics[i]);
        let second = current.is_some_and(|l| !l.translation.trim().is_empty())
            && matches!(s.content_mode.as_str(), "adaptive" | "bilingual");
        let double = s.content_mode == "double-line" || s.content_mode == "adaptive" && !second;
        let controls = ui.controls();
        let previous = self.previous.take();
        let artist = s
            .current_song
            .as_ref()
            .map(|t| t.artist.as_str())
            .unwrap_or("");
        g.paint(surface, |c| {
            if ui.hover == Some(Hit::Cover) {
                c.fill(
                    6.,
                    6.,
                    32.,
                    32.,
                    if circle { 16. } else { 9. },
                    color("000000", 0.48),
                );
                c.label("↗", 6., 6., 32., 32., 17., color("ffffff", 1.), true)?;
            }
            if ui.volume {
                let v = s.clock.volume.clamp(0, 100);
                c.label(
                    if v == 0 { "×" } else { "♪" },
                    44.,
                    0.,
                    31.,
                    44.,
                    17.,
                    text,
                    true,
                )?;
                let filled = (width - 135.) * v as f32 / 100.;
                c.fill(78., 20., width - 135., 4., 2., soft);
                c.fill(78., 20., filled, 4., 2., text);
                c.fill(73. + filled, 17., 10., 10., 5., text);
                c.label(&v.to_string(), width - 53., 0., 31., 44., 11., text, true)?;
            } else if controls {
                for (hit, cx) in ui.buttons() {
                    let x = cx as f32;
                    if ui.hover == Some(hit) || hit == Hit::Play {
                        c.fill(x - 12., 10., 24., 24., 12., soft)
                    }
                    icon(c, hit, x, 22., ui, text)?;
                }
                if width > 355. {
                    c.label(title, 46., 0., width - 234., 44., 12., text, false)?
                }
            } else {
                if show_title {
                    c.label(title, 46., 2., area, 17., 11., dim, false)?
                }
                if current.is_none() && ui.gap.is_none() {
                    let label = if s.current_song.is_none() {
                        "享受音乐时光"
                    } else if show_title && !artist.is_empty() {
                        artist
                    } else if s.lyrics_status == "loading" {
                        "歌词加载中…"
                    } else if s.lyrics_status == "error" {
                        "歌词暂不可用"
                    } else if !s.parsed_lyrics.is_empty() {
                        ""
                    } else {
                        "暂无歌词"
                    };
                    c.label(
                        label,
                        46.,
                        if show_title { 18. } else { 0. },
                        area,
                        if show_title { 24. } else { 44. },
                        13.,
                        text,
                        false,
                    )?;
                }
            }
            if controls || ui.volume {
                c.label("×", width - 20., 1., 15., 17., 13., dim, true)?
            }
            Ok(())
        })?;
        g.group(root, 0., 0.)?.SetContent(surface)?;
        if let Some(panel) = ui.panel {
            g.scale = ui.scale;
            let width = ui.width() as f32;
            let height = ui.panel_height as f32;
            let root = &g.group(&self.content, 0., 0.)?;
            root.SetOffsetY2(ui.panel_top_px() as f32)?;
            g.clip(root, width, height, 0.)?;
            let surface = self.panel.get(g, width, ui.panel_height)?;
            g.paint(surface, |c| {
                let separator = if ui.panel_above { height - 1. } else { 0. };
                c.fill(0., separator, width, 1., 0., soft);
                for (tab, x, w, label) in [
                    (Panel::Lyrics, 8., 52., "歌词".to_string()),
                    (Panel::Queue, 64., 86., format!("队列  {}", ui.queue.len())),
                ] {
                    if panel == tab {
                        c.fill(x, 9., w, 25., 12., soft)
                    }
                    c.label(
                        &label,
                        x,
                        9.,
                        w,
                        25.,
                        12.,
                        if panel == tab { text } else { dim },
                        true,
                    )?;
                }
                icon(c, Hit::Collapse, width - 23., 21., ui, dim)?;
                if ui.row_count() == 0 {
                    c.label(
                        if panel == Panel::Queue {
                            "队列为空"
                        } else {
                            "暂无歌词"
                        },
                        0.,
                        ROW_TOP as f32,
                        width,
                        (height - ROW_TOP as f32).max(1.),
                        13.,
                        dim,
                        true,
                    )?
                }
                for index in ui.scroll..(ui.scroll + ui.visible_rows()).min(ui.row_count()) {
                    let y = (ROW_TOP + (index - ui.scroll) as i32 * ROW) as f32;
                    if ui.hover == Some(Hit::Row(index)) {
                        c.fill(7., y, width - 14., 42., 8., soft)
                    }
                    match panel {
                        Panel::Lyrics => {
                            let line = &s.parsed_lyrics[ui.visible_lines[index]];
                            if Some(index) != active {
                                c.label(
                                    &line.text,
                                    16.,
                                    y,
                                    width - 32.,
                                    if line.translation.is_empty() {
                                        42.
                                    } else {
                                        23.
                                    },
                                    13.,
                                    dim,
                                    false,
                                )?;
                            }
                            c.label(
                                &line.translation,
                                16.,
                                y + 21.,
                                width - 32.,
                                18.,
                                11.,
                                dim,
                                false,
                            )?;
                        }
                        Panel::Queue => {
                            let path = &ui.queue[index];
                            let item = self.songs.get(path);
                            let selected = Some(path) == s.clock.song_path.as_ref();
                            let num = if selected {
                                "♫".to_string()
                            } else {
                                (index + 1).to_string()
                            };
                            c.label(&num, 5., y, 31., 42., 11., dim, true)?;
                            let name = item
                                .map(|t| {
                                    if t.title.is_empty() {
                                        &t.name
                                    } else {
                                        &t.title
                                    }
                                })
                                .map(String::as_str)
                                .unwrap_or_else(|| path.rsplit(['/', '\\']).next().unwrap_or(path));
                            c.label(
                                name,
                                38.,
                                y,
                                width - 90.,
                                23.,
                                12.,
                                if selected {
                                    color(
                                        s.lyric_highlight_color.as_deref().unwrap_or(&s.text_color),
                                        1.,
                                    )
                                } else {
                                    text
                                },
                                false,
                            )?;
                            if let Some(song) = item {
                                c.label(
                                    &song.artist,
                                    38.,
                                    y + 20.,
                                    width - 90.,
                                    18.,
                                    10.,
                                    dim,
                                    false,
                                )?;
                                c.label(
                                    &format!("{}:{:02}", song.duration / 60, song.duration % 60),
                                    width - 49.,
                                    y,
                                    39.,
                                    42.,
                                    10.,
                                    dim,
                                    true,
                                )?;
                            }
                        }
                    }
                }
                if ui.max_scroll() > 0 {
                    let track = ROW as f32 * ui.visible_rows() as f32;
                    let h = (track * ui.visible_rows() as f32 / ui.row_count() as f32).max(8.);
                    c.fill(
                        width - 6.,
                        ROW_TOP as f32 + (track - h) * ui.scroll as f32 / ui.max_scroll() as f32,
                        3.,
                        h,
                        1.5,
                        dim,
                    );
                }
                Ok(())
            })?;
            g.group(root, 0., 0.)?.SetContent(surface)?;
            if let Some(i) = active.filter(|&i| {
                panel == Panel::Lyrics && i >= ui.scroll && i < ui.scroll + ui.visible_rows()
            }) {
                let line = &s.parsed_lyrics[ui.visible_lines[i]];
                lyric(
                    g,
                    root,
                    ui,
                    line,
                    false,
                    16.,
                    (ROW_TOP + (i - ui.scroll) as i32 * ROW) as f32,
                    width - 32.,
                    if line.translation.is_empty() {
                        42.
                    } else {
                        23.
                    },
                    14.,
                )?;
            }
        } else if !controls && !ui.volume {
            if let Some((start, end)) = ui.gap {
                for n in 0..3 {
                    let x = 47. + n as f32 * 11.;
                    let y = if show_title { 27. } else { 19. };
                    g.layer(root, x, y, 6., 6., |c| {
                        c.fill(0., 0., 6., 6., 3., dim);
                        Ok(())
                    })?;
                    let dot = color(
                        s.lyric_highlight_color.as_deref().unwrap_or(&s.text_color),
                        1.,
                    );
                    let v = g.layer(root, x, y, 6., 6., |c| {
                        c.fill(0., 0., 6., 6., 3., dot);
                        Ok(())
                    })?;
                    let clip = g.clip(&v, 6., 6., 0.)?;
                    let span = (end - start) / 3.;
                    let t = start + n as f64 * span;
                    g.animate(
                        &[(t, 0.), (t + span, 6.)],
                        ui.now,
                        s.clock.is_playing,
                        |x| clip.SetRight2(x),
                        |a| clip.SetRight(a),
                    )?;
                }
            } else if let Some(l) = current {
                let one = single || !show_title && !double && !second;
                if double {
                    let stack = g.group(root, 46., 3.)?;
                    g.clip(&stack, area, 38., 0.)?;
                    let rows = g.group(&stack, 0., 0.)?;
                    let cue = ui.cue.unwrap();
                    if let Some((old, previous_time)) =
                        previous.filter(|&(old, _)| old != cue && old < s.parsed_lyrics.len())
                    {
                        let forward = previous_time < ui.now;
                        let offset = if forward { 19. } else { -19. };
                        let y = if forward { -19. } else { 38. };
                        g.layer(&rows, 0., y, area, 19., |c| {
                            c.label(
                                &s.parsed_lyrics[old].text,
                                0.,
                                0.,
                                area,
                                19.,
                                12.,
                                dim,
                                false,
                            )
                        })?;
                        g.animate(
                            &[(0., offset), (0.09, offset * 0.24), (0.19, 0.)],
                            0.,
                            true,
                            |v| rows.SetOffsetY2(v),
                            |a| rows.SetOffsetY(a),
                        )?;
                    }
                    self.previous = Some((cue, ui.now));
                    lyric(g, &rows, ui, l, false, 0., 0., area, 19., 12.)?;
                    if let Some(i) = ui.upcoming {
                        g.layer(&rows, 0., 19., area, 19., |c| {
                            c.label(&s.parsed_lyrics[i].text, 0., 0., area, 19., 12., dim, false)
                        })?;
                    }
                } else {
                    lyric(
                        g,
                        root,
                        ui,
                        l,
                        false,
                        46.,
                        if show_title {
                            18.
                        } else if one {
                            0.
                        } else {
                            2.
                        },
                        area,
                        if one { 44. } else { 22. },
                        13.,
                    )?;
                    if second {
                        lyric(g, root, ui, l, true, 46., 23., area, 18., 11.)?;
                    }
                }
            }
        }
        g.device.Commit()
    }
}

unsafe fn icon(c: &Canvas, hit: Hit, x: f32, y: f32, ui: &Ui, t: Color) -> Result<()> {
    let line = |a: f32, b: f32, d: f32, e: f32| c.line((x + a, y + b), (x + d, y + e), 1.55, t);
    match hit {
        Hit::Play if ui.state.clock.is_playing => {
            for k in [-4., 1.] {
                c.fill(x + k, y - 5., 3., 10., 0.6, t)
            }
        }
        Hit::Play => c.label("▶", x - 8., y - 10., 17., 20., 13., t, true)?,
        Hit::Prev | Hit::Next => {
            let d = if hit == Hit::Prev { -1. } else { 1. };
            line(5. * d, -5., 5. * d, 5.);
            c.label(
                if d > 0. { "▶" } else { "◀" },
                x - 7. - d,
                y - 10.,
                14.,
                20.,
                11.,
                t,
                true,
            )?
        }
        Hit::Panel => {
            for k in [-4., 0., 4.] {
                line(-6., k, -4., k);
                line(-2., k, 6., k)
            }
        }
        Hit::Volume => {
            line(-6., -2., -3., -2.);
            line(-6., 2., -3., 2.);
            line(-6., -2., -6., 2.);
            line(-3., -2., 1., -5.);
            line(-3., 2., 1., 5.);
            line(1., -5., 1., 5.);
            line(4., -3., 6., 0.);
            line(6., 0., 4., 3.)
        }
        Hit::Collapse => {
            let d = if ui.panel_above { -1. } else { 1. };
            line(-5., 2. * d, 0., -3. * d);
            line(0., -3. * d, 5., 2. * d)
        }
        _ => {}
    }
    Ok(())
}

unsafe fn lyric(
    g: &Graphics,
    parent: &Visual,
    ui: &Ui,
    line: &Line,
    translation: bool,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    size: f32,
) -> Result<()> {
    let s = &ui.state;
    let (text, words) = if translation {
        (&line.translation, &line.translation_words)
    } else {
        (&line.text, &line.words)
    };
    if text.is_empty() {
        return Ok(());
    }
    let l = layout(&g.write, text, size, 8192., h)?;
    let mut metrics = DWRITE_TEXT_METRICS::default();
    l.GetMetrics(&mut metrics)?;
    let length = metrics
        .widthIncludingTrailingWhitespace
        .max(1.)
        .min(8192. / g.scale);
    let mut points = vec![(line.time, 0.)];
    let mut pos = 0;
    let mut idx = 0;
    for word in words {
        if word.text.is_empty() || word.end <= word.start {
            continue;
        }
        let Some(offset) = text[pos..].find(&word.text) else {
            continue;
        };
        let consumed = offset + word.text.len();
        idx += text[pos..pos + consumed].encode_utf16().count() as u32;
        pos += consumed;
        let mut px = 0.;
        let mut py = 0.;
        let mut hit = DWRITE_HIT_TEST_METRICS::default();
        l.HitTestTextPosition(idx.saturating_sub(1), true, &mut px, &mut py, &mut hit)?;
        let &(last, width) = points.last().unwrap();
        if word.start > last {
            points.push((word.start, width))
        }
        if word.end > last {
            points.push((word.end, px.clamp(width, length)))
        }
    }
    if points.len() == 1 {
        points.push((line.end_time.max(line.time + 0.01), length))
    }
    let viewport = g.group(parent, x, y)?;
    g.clip(&viewport, w, h, 0.)?;
    let row = g.group(&viewport, 0., 0.)?;
    let karaoke =
        s.lyric_effect != "none" && (!translation || s.translation_karaoke && !words.is_empty());
    let base = color(&s.text_color, if karaoke { 0.52 } else { 0.95 });
    let draw = |c: &Canvas, col| {
        c.text(&l, 0., 0., col);
        Ok(())
    };
    g.layer(&row, 0., 0., length + 2., h, |c| draw(c, base))?;
    if karaoke {
        let bright = color(
            s.lyric_highlight_color.as_deref().unwrap_or(&s.text_color),
            1.,
        );
        let upper = g.layer(&row, 0., 0., length + 2., h, |c| draw(c, bright))?;
        let clip = g.clip(&upper, length + 2., h, 0.)?;
        g.animate(
            &points,
            ui.now,
            s.clock.is_playing,
            |x| clip.SetRight2(x),
            |a| clip.SetRight(a),
        )?;
    }
    if length > w {
        for (_, v) in &mut points {
            *v = if words.is_empty() {
                -*v * (length - w) / length
            } else {
                -(*v - w * 0.65).clamp(0., length - w)
            }
        }
        g.animate(
            &points,
            ui.now,
            s.clock.is_playing,
            |v| row.SetOffsetX2(v),
            |a| row.SetOffsetX(a),
        )?;
    }
    Ok(())
}
