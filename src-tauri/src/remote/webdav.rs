use super::types::{RemoteFileEntry, RemoteSourceCredentials};
use crate::music::scan_settings::LibraryScanSettings;
use encoding_rs::GBK;
use quick_xml::events::Event;
use quick_xml::Reader;
use reqwest::header::{
    HeaderMap, HeaderValue, ACCEPT_ENCODING, CONTENT_RANGE, CONTENT_TYPE, ETAG, IF_MATCH, IF_RANGE,
    IF_UNMODIFIED_SINCE, LAST_MODIFIED, RANGE,
};
use reqwest::{Client, Method, StatusCode};
use std::collections::VecDeque;
use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;
use tokio::io::AsyncWriteExt;

pub(crate) fn shared_client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(300))
            .pool_max_idle_per_host(4)
            .build()
            .expect("build webdav http client")
    })
}

#[derive(Debug, PartialEq, Eq)]
enum DownloadWriteMode {
    Fresh,
    Append,
}

fn choose_download_write_mode(existing_bytes: u64, status: StatusCode) -> DownloadWriteMode {
    if existing_bytes > 0 && status == StatusCode::PARTIAL_CONTENT {
        DownloadWriteMode::Append
    } else {
        DownloadWriteMode::Fresh
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::StatusCode;

    fn remote_source(base_url: &str, root_path: &str) -> RemoteSourceCredentials {
        RemoteSourceCredentials {
            id: "source".to_string(),
            name: "Source".to_string(),
            provider: "webdav".to_string(),
            base_url: base_url.to_string(),
            username: None,
            password: None,
            root_path: root_path.to_string(),
            enabled: true,
            last_sync_at: None,
            last_sync_error: None,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn build_url_keeps_root_path_for_root_relative_file() {
        assert_eq!(
            build_url(
                &remote_source("https://dav.example.com", "/music"),
                "/song.wav"
            ),
            "https://dav.example.com/music/song.wav"
        );
    }

    #[test]
    fn build_url_keeps_same_named_subdirectory_under_source_root() {
        assert_eq!(
            build_url(
                &remote_source("https://dav.example.com", "/music"),
                "/music/song.wav"
            ),
            "https://dav.example.com/music/music/song.wav"
        );
    }

    #[test]
    fn build_url_combines_base_path_and_root_path() {
        assert_eq!(
            build_url(
                &remote_source("https://dav.example.com/dav", "/music"),
                "/song.wav"
            ),
            "https://dav.example.com/dav/music/song.wav"
        );
    }

    #[test]
    fn href_to_remote_path_strips_source_root_path() {
        assert_eq!(
            href_to_remote_path(
                "/music/song.wav",
                &remote_source("https://dav.example.com", "/music")
            ),
            Some("/song.wav".to_string())
        );
        assert_eq!(
            href_to_remote_path(
                "/music/",
                &remote_source("https://dav.example.com", "/music")
            ),
            Some("/".to_string())
        );
    }

    #[test]
    fn resumes_when_partial_file_gets_partial_content() {
        assert_eq!(
            choose_download_write_mode(1024, StatusCode::PARTIAL_CONTENT),
            DownloadWriteMode::Append
        );
    }

    #[test]
    fn restarts_when_server_ignores_range_request() {
        assert_eq!(
            choose_download_write_mode(1024, StatusCode::OK),
            DownloadWriteMode::Fresh
        );
    }

    #[test]
    fn starts_fresh_without_partial_file() {
        assert_eq!(
            choose_download_write_mode(0, StatusCode::OK),
            DownloadWriteMode::Fresh
        );
    }

    #[test]
    fn decodes_gbk_lyrics_text() {
        let (bytes, _, _) = GBK.encode("[00:01.00]中文歌词");

        assert_eq!(decode_text_bytes(&bytes), "[00:01.00]中文歌词");
    }

    #[test]
    fn strips_utf8_bom_from_lyrics_text() {
        assert_eq!(
            decode_text_bytes(b"\xef\xbb\xbf[00:01.00]hello"),
            "[00:01.00]hello"
        );
    }
}

fn normalize_remote_path(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let trimmed = normalized.trim();
    if trimmed.is_empty() || trimmed == "/" {
        "/".to_string()
    } else if trimmed.starts_with('/') {
        trimmed.trim_end_matches('/').to_string()
    } else {
        format!("/{}", trimmed.trim_end_matches('/'))
    }
}

fn encode_path(path: &str) -> String {
    path.split('/')
        .filter(|segment| !segment.is_empty())
        .map(urlencoding::encode)
        .collect::<Vec<_>>()
        .join("/")
}

fn path_for_request(source: &RemoteSourceCredentials, path: &str) -> String {
    let normalized = normalize_remote_path(path);
    let root = normalize_remote_path(&source.root_path);
    if root == "/" {
        normalized
    } else if normalized == "/" {
        root
    } else {
        format!(
            "{}/{}",
            root.trim_end_matches('/'),
            normalized.trim_start_matches('/')
        )
    }
}

pub(crate) fn build_url(source: &RemoteSourceCredentials, path: &str) -> String {
    let base = source.base_url.trim_end_matches('/');
    let encoded = encode_path(&path_for_request(source, path));
    if encoded.is_empty() {
        format!("{base}/")
    } else {
        format!("{base}/{encoded}")
    }
}

fn file_name(path: &str) -> String {
    path.trim_end_matches('/')
        .rsplit('/')
        .next()
        .filter(|value| !value.is_empty())
        .unwrap_or(path)
        .to_string()
}

fn auth_request(
    request: reqwest::RequestBuilder,
    source: &RemoteSourceCredentials,
) -> reqwest::RequestBuilder {
    match source.username.as_deref() {
        Some(username) if !username.trim().is_empty() => {
            request.basic_auth(username.to_string(), source.password.clone())
        }
        _ => request,
    }
}

fn propfind_body() -> &'static str {
    r#"<?xml version="1.0" encoding="utf-8" ?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:resourcetype />
    <d:getcontentlength />
    <d:getlastmodified />
    <d:getetag />
  </d:prop>
</d:propfind>"#
}

fn local_name(name: &[u8]) -> String {
    let raw = String::from_utf8_lossy(name);
    raw.rsplit(':').next().unwrap_or(&raw).to_string()
}

fn decode_text_bytes(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(text) => text.trim_start_matches('\u{feff}').to_string(),
        Err(_) => {
            let (decoded, _, _) = GBK.decode(bytes);
            decoded.trim_start_matches('\u{feff}').to_string()
        }
    }
}

fn href_to_remote_path(href: &str, source: &RemoteSourceCredentials) -> Option<String> {
    let absolute = reqwest::Url::parse(href).ok();
    let href = absolute.as_ref().map_or(href, |url| url.path());
    let decoded = urlencoding::decode(href).ok()?.replace('\\', "/");
    let base_path = reqwest::Url::parse(&source.base_url)
        .ok()
        .and_then(|url| {
            urlencoding::decode(url.path().trim_end_matches('/'))
                .ok()
                .map(|s| s.into_owned())
        })
        .unwrap_or_default();
    let root = normalize_remote_path(&source.root_path);
    let mut path = decoded.as_str();

    if !base_path.is_empty() && (path == base_path || path.starts_with(&format!("{base_path}/"))) {
        path = &path[base_path.len()..];
    }

    let path_string = normalize_remote_path(path);
    if root != "/" && (path_string == root || path_string.starts_with(&format!("{root}/"))) {
        let relative = path_string[root.len()..].trim_start_matches('/');
        Some(if relative.is_empty() {
            "/".to_string()
        } else {
            format!("/{relative}")
        })
    } else if root == "/" {
        Some(path_string)
    } else {
        None
    }
}

fn parse_propfind_response(
    xml: &str,
    source: &RemoteSourceCredentials,
) -> Result<Vec<RemoteFileEntry>, String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);

    let mut entries = Vec::new();
    let mut in_response = false;
    let mut complete = false;
    let mut in_propstat = false;
    let mut prop_ok = false;
    let mut prop_has_type = false;
    let mut type_ok = false;
    let mut href = String::new();
    let mut size = 0u64;
    let mut etag: Option<String> = None;
    let mut modified_at: Option<String> = None;
    let mut is_dir = false;

    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => {
                let name = local_name(event.name().as_ref());
                if name == "response" {
                    if in_response || complete {
                        return Err("WebDAV 目录响应格式异常".to_string());
                    }
                    in_response = true;
                    type_ok = false;
                    href.clear();
                    size = 0;
                    etag = None;
                    modified_at = None;
                    is_dir = false;
                } else if in_response {
                    let mut read_value = || -> Result<String, String> {
                        let raw = reader.read_text(event.name()).map_err(|e| e.to_string())?;
                        quick_xml::escape::unescape(raw.trim())
                            .map(|text| text.into_owned())
                            .map_err(|e| e.to_string())
                    };
                    match name.as_str() {
                        "propstat" => {
                            in_propstat = true;
                            prop_has_type = false;
                            prop_ok = false;
                        }
                        "resourcetype" => prop_has_type = true,
                        "collection" => is_dir = true,
                        "href" => href = read_value()?,
                        "getcontentlength" => size = read_value()?.parse().unwrap_or(0),
                        "getetag" => etag = Some(read_value()?.trim_matches('"').to_string()),
                        "getlastmodified" => modified_at = Some(read_value()?),
                        "status" => {
                            let status = read_value()?;
                            prop_ok = status.split_whitespace().nth(1) == Some("200");
                            if !in_propstat && !prop_ok {
                                return Err(format!("WebDAV 无法读取目录条目：{status}"));
                            }
                        }
                        _ => {}
                    }
                }
            }
            Ok(Event::Empty(event)) => match local_name(event.name().as_ref()).as_str() {
                "response" => return Err("WebDAV 目录条目不完整".to_string()),
                "resourcetype" if in_response => prop_has_type = true,
                "collection" if in_response => is_dir = true,
                _ => {}
            },
            Ok(Event::End(event)) => {
                let name = local_name(event.name().as_ref());
                if name == "multistatus" {
                    complete = true;
                } else if name == "propstat" {
                    // A separate 404 for optional properties is common. Only
                    // trust a resource type from a successful property group.
                    type_ok |= prop_ok && prop_has_type;
                    in_propstat = false;
                } else if name == "response" && in_response {
                    if !type_ok || href.is_empty() {
                        return Err("WebDAV 目录条目不完整".to_string());
                    }
                    let remote_path =
                        href_to_remote_path(&href, source).ok_or("WebDAV 目录路径无效")?;
                    entries.push(RemoteFileEntry {
                        name: file_name(&remote_path),
                        remote_path,
                        size,
                        etag: etag.take(),
                        modified_at: modified_at.take(),
                        is_dir,
                    });
                    in_response = false;
                }
            }
            Ok(Event::Eof) if !complete || in_response => {
                return Err("WebDAV 目录响应不完整".to_string());
            }
            Ok(Event::Eof) => break,
            Err(error) => return Err(error.to_string()),
            _ => {}
        }
    }

    Ok(entries)
}

pub(crate) async fn list_directory(
    client: &Client,
    source: &RemoteSourceCredentials,
    path: &str,
) -> Result<Vec<RemoteFileEntry>, String> {
    let method = Method::from_bytes(b"PROPFIND").map_err(|error| error.to_string())?;
    let mut headers = HeaderMap::new();
    headers.insert("Depth", HeaderValue::from_static("1"));
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/xml"));

    let request = client
        .request(method, build_url(source, path))
        .headers(headers)
        .body(propfind_body().to_string());
    let response = auth_request(request, source)
        .send()
        .await
        .map_err(|error| error.to_string())?;

    if !response.status().is_success() {
        return Err(format!("WebDAV 返回状态码 {}", response.status()));
    }

    let text = response.text().await.map_err(|error| error.to_string())?;
    let root = normalize_remote_path(path);
    let entries = parse_propfind_response(&text, source)?;
    if !entries
        .iter()
        .any(|entry| entry.is_dir && entry.remote_path == root)
    {
        return Err(format!("WebDAV 未返回所请求的目录：{root}"));
    }
    Ok(entries
        .into_iter()
        .filter(|entry| entry.remote_path != root)
        .collect())
}

pub(crate) async fn collect_audio_files(
    source: &RemoteSourceCredentials,
    settings: &LibraryScanSettings,
) -> Result<Vec<RemoteFileEntry>, String> {
    let client = shared_client();
    let mut queue = VecDeque::from(["/".to_string()]);
    let mut files = Vec::new();

    while let Some(path) = queue.pop_front() {
        let entries = list_directory(client, source, &path).await?;
        let mut seen = std::collections::HashSet::new();
        for entry in &entries {
            let parent = entry.remote_path.rsplit_once('/').map(|(parent, _)| parent);
            if parent != Some(path.trim_end_matches('/')) || !seen.insert(&entry.remote_path) {
                return Err(format!("WebDAV 目录包含重复或越界条目：{path}"));
            }
        }
        for entry in entries {
            if settings.excludes_relative_directory(&entry.remote_path, true) {
                continue;
            }
            if entry.is_dir {
                queue.push_back(entry.remote_path);
            } else if settings
                .includes_extension(entry.remote_path.rsplit('.').next().unwrap_or_default())
            {
                files.push(entry);
            }
        }
    }

    Ok(files)
}

pub(crate) async fn test_connection(source: &RemoteSourceCredentials) -> Result<(), String> {
    let client = shared_client();
    list_directory(&client, source, "/").await?;
    Ok(())
}

pub(crate) async fn read_text_file(
    source: &RemoteSourceCredentials,
    path: &str,
) -> Result<Option<String>, String> {
    let client = shared_client();
    let response = auth_request(client.get(build_url(source, path)), source)
        .send()
        .await
        .map_err(|error| error.to_string())?;

    if response.status() == StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(format!("WebDAV 返回状态码 {}", response.status()));
    }

    response
        .bytes()
        .await
        .map(|bytes| Some(decode_text_bytes(&bytes)))
        .map_err(|error| error.to_string())
}

#[derive(Clone, Copy)]
enum DownloadValidator<'a> {
    Etag(&'a str),
    Modified(&'a str),
}

// cache::cache_version uses a NUL prefix for the size/mtime fallback.
// Size alone cannot establish that an existing partial file is current.
fn download_constraints(version: Option<&str>) -> (Option<DownloadValidator<'_>>, Option<u64>) {
    let Some(version) = version.filter(|value| !value.is_empty()) else {
        return (None, None);
    };
    if let Some(fallback) = version.strip_prefix('\0') {
        let Some((size, modified)) = fallback.split_once(':') else {
            return (None, None);
        };
        return (
            (!modified.is_empty()).then_some(DownloadValidator::Modified(modified)),
            size.parse().ok().filter(|size| *size > 0),
        );
    }
    (
        Some(DownloadValidator::Etag(version.trim_matches('"'))),
        None,
    )
}

fn download_length(
    response: &reqwest::Response,
    existing: u64,
    validator: Option<DownloadValidator<'_>>,
    expected_size: Option<u64>,
) -> Result<Option<u64>, String> {
    let headers = response.headers();
    let partial = response.status() == StatusCode::PARTIAL_CONTENT;
    let matches = match validator {
        Some(DownloadValidator::Etag(tag)) => headers
            .get(ETAG)
            .map(|value| value.to_str().is_ok_and(|s| s.trim_matches('"') == tag)),
        Some(DownloadValidator::Modified(time)) => headers
            .get(LAST_MODIFIED)
            .map(|value| value.to_str().is_ok_and(|s| s == time)),
        None => None,
    };
    // If-Range can fall back to 200 when the validator no longer matches.
    // Without an echoed validator retry a conditional full GET instead.
    if matches == Some(false) || (existing > 0 && matches != Some(true)) {
        return Err("远程文件版本已变更或无法验证，无法续传".to_string());
    }

    let length = response.content_length();
    if !partial {
        if response.status() != StatusCode::OK || headers.contains_key(CONTENT_RANGE) {
            return Err("远程文件下载响应异常".to_string());
        }
        if length
            .zip(expected_size)
            .is_some_and(|(actual, expected)| actual != expected)
        {
            return Err("远程文件大小已变更".to_string());
        }
        return Ok(length.or(expected_size));
    }

    // We requested the entire suffix. Never publish a shorter range, even
    // when the server's Content-Length accurately describes that fragment.
    let range = headers
        .get(CONTENT_RANGE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split_once(' '))
        .filter(|(unit, _)| unit.eq_ignore_ascii_case("bytes"))
        .and_then(|(_, value)| value.split_once('/'))
        .and_then(|(interval, total)| {
            let (start, end) = interval.split_once('-')?;
            Some((
                start.parse::<u64>().ok()?,
                end.parse::<u64>().ok()?,
                total.parse::<u64>().ok()?,
            ))
        });
    let Some((start, end, total)) = range else {
        return Err("远程文件续传缺少有效的 Content-Range".to_string());
    };
    if existing == 0
        || start != existing
        || end < start
        || end.checked_add(1) != Some(total)
        || expected_size.is_some_and(|size| size != total)
        || length.is_some_and(|length| length != total - start)
    {
        return Err("远程文件续传范围或总长度不匹配".to_string());
    }
    Ok(Some(total))
}

pub(crate) async fn download_file_to_path(
    source: &RemoteSourceCredentials,
    remote_path: &str,
    target_path: &Path,
    version: Option<&str>,
    mut on_progress: impl FnMut(u64, Option<u64>) + Send,
) -> Result<(), String> {
    let client = shared_client();
    let (validator, expected_size) = download_constraints(version);
    let condition = match validator {
        Some(DownloadValidator::Etag(tag)) if !tag.starts_with("W/") => {
            Some((IF_MATCH, format!("\"{tag}\"")))
        }
        Some(DownloadValidator::Modified(time)) => Some((IF_UNMODIFIED_SINCE, time.to_owned())),
        _ => None,
    };
    let mut request = client
        .get(build_url(source, remote_path))
        .header(ACCEPT_ENCODING, "identity");
    let mut existing_bytes = 0;
    if let Some((header, value)) = condition {
        existing_bytes = tokio::fs::metadata(target_path)
            .await
            .ok()
            .map(|metadata| metadata.len())
            .filter(|length| expected_size.is_none_or(|size| *length < size))
            .unwrap_or(0);
        request = if existing_bytes > 0 {
            request
                .header(RANGE, format!("bytes={existing_bytes}-"))
                .header(IF_RANGE, value)
        } else {
            request.header(header, value)
        };
    }
    let mut response = auth_request(request, source)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if existing_bytes > 0
        && matches!(
            response.status(),
            StatusCode::RANGE_NOT_SATISFIABLE | StatusCode::PRECONDITION_FAILED
        )
    {
        // Retry from zero after an invalid offset or failed precondition.
        tokio::fs::remove_file(target_path)
            .await
            .map_err(|error| error.to_string())?;
    }
    if !response.status().is_success() {
        return Err(format!("远程文件下载失败：{}", response.status()));
    }

    let total = match download_length(&response, existing_bytes, validator, expected_size) {
        Ok(total) => total,
        Err(error) => {
            if existing_bytes > 0 {
                tokio::fs::remove_file(target_path)
                    .await
                    .map_err(|e| e.to_string())?;
            }
            return Err(error);
        }
    };
    let write_mode = choose_download_write_mode(existing_bytes, response.status());
    let mut downloaded = match write_mode {
        DownloadWriteMode::Append => existing_bytes,
        DownloadWriteMode::Fresh => 0,
    };
    on_progress(downloaded, total);

    let mut file = match write_mode {
        DownloadWriteMode::Append => tokio::fs::OpenOptions::new()
            .append(true)
            .open(target_path)
            .await
            .map_err(|error| error.to_string())?,
        DownloadWriteMode::Fresh => tokio::fs::File::create(target_path)
            .await
            .map_err(|error| error.to_string())?,
    };
    while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
        downloaded = downloaded.saturating_add(chunk.len() as u64);
        if total.is_some_and(|length| downloaded > length) {
            return Err("远程文件超过预期长度".to_string());
        }
        file.write_all(&chunk)
            .await
            .map_err(|error| error.to_string())?;
        on_progress(downloaded, total);
    }
    file.flush().await.map_err(|error| error.to_string())?;
    if total.is_some_and(|length| downloaded != length)
        || (write_mode == DownloadWriteMode::Append
            && file
                .metadata()
                .await
                .map_err(|error| error.to_string())?
                .len()
                != downloaded)
    {
        return Err("远程文件下载不完整".to_string());
    }
    Ok(())
}
