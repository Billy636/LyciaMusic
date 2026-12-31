use super::{
    read_naming_tags, rename::Stamp, render_preview, NamingTags, PreviewRequest, ToolboxPreviewItem,
};
use crate::music::utils::is_supported_library_extension;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use walkdir::WalkDir;

#[derive(Default)]
pub(super) struct Folder {
    pub names: HashSet<String>,
    pub files: Vec<(PathBuf, NamingTags)>,
}

pub(super) struct Snapshot {
    pub folders: Vec<Folder>,
    stamps: Arc<HashMap<PathBuf, Stamp>>,
}

pub(super) fn scan(
    root: &str,
    recursive: bool,
    cancelled: &AtomicBool,
) -> Result<Snapshot, String> {
    if !Path::new(root).is_dir() {
        return Err(format!("文件夹不存在: {root}"));
    }
    let mut folders = BTreeMap::<PathBuf, Folder>::new();
    let mut stamps = HashMap::new();
    let mut walk = WalkDir::new(root).min_depth(1);
    if !recursive {
        walk = walk.max_depth(1);
    }
    for entry in walk {
        if cancelled.load(Ordering::Relaxed) {
            return Err("已取消文件夹扫描".into());
        }
        let entry = entry.map_err(|e| format!("读取文件夹失败：{e}"))?;
        let path = entry.path();
        let Some(parent) = path.parent() else {
            continue;
        };
        let folder = folders.entry(parent.to_owned()).or_default();
        // 文件夹和非音频文件同样占用名字，冲突只在同一目录内计算。
        folder
            .names
            .insert(entry.file_name().to_string_lossy().to_lowercase());
        if entry.file_type().is_file()
            && path.extension().is_some_and(|ext| {
                is_supported_library_extension(&ext.to_string_lossy().to_ascii_lowercase())
            })
        {
            // 先记录身份。无法读取文件状态时仍允许预览，应用时拒绝该项。
            if let Some(stamp) = entry
                .metadata()
                .ok()
                .and_then(|m| Stamp::from_metadata(&m).ok())
            {
                stamps.insert(path.to_owned(), stamp);
            }
            let tags = read_naming_tags(path);
            folder.files.push((entry.into_path(), tags));
        }
    }
    Ok(Snapshot {
        folders: folders.into_values().collect(),
        stamps: Arc::new(stamps),
    })
}

struct Session {
    root: String,
    recursive: bool,
    cancelled: AtomicBool,
    snapshot: OnceLock<Result<Snapshot, String>>,
}

// 仅保留当前工作台的扫描。换目录、重扫或退出后，旧任务不能覆盖新快照。
struct PreviewCache {
    latest: u64,
    session: Option<Arc<Session>>,
}

static ACTIVE: Mutex<PreviewCache> = Mutex::new(PreviewCache {
    latest: 0,
    session: None,
});
const EXPIRED: &str = "文件预览已失效，请重新扫描";

pub(super) async fn preview(
    id: u64,
    root: String,
    request: PreviewRequest,
    reuse: bool,
) -> Result<Vec<ToolboxPreviewItem>, String> {
    let session = {
        let mut active = ACTIVE.lock().map_err(|e| e.to_string())?;
        if reuse {
            active
                .session
                .as_ref()
                .filter(|s| {
                    active.latest == id && s.root == root && s.recursive == request.recursive
                })
                .cloned()
                .ok_or(EXPIRED)?
        } else {
            if id <= active.latest {
                return Err(EXPIRED.into());
            }
            active.latest = id;
            let next = Arc::new(Session {
                root,
                recursive: request.recursive,
                cancelled: AtomicBool::new(false),
                snapshot: OnceLock::new(),
            });
            if let Some(old) = active.session.replace(next.clone()) {
                old.cancelled.store(true, Ordering::Relaxed);
            }
            next
        }
    };
    tauri::async_runtime::spawn_blocking(move || {
        // 扫描尚未完成时编辑模板也复用同一次读盘。全局锁不参与文件读取。
        let result = session
            .snapshot
            .get_or_init(|| scan(&session.root, session.recursive, &session.cancelled));
        if session.cancelled.load(Ordering::Relaxed) {
            return Err(EXPIRED.to_owned());
        }
        render_preview(result.as_ref().map_err(Clone::clone)?, request)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(super) fn expected_stamps(id: u64) -> Result<Arc<HashMap<PathBuf, Stamp>>, String> {
    let active = ACTIVE.lock().map_err(|e| e.to_string())?;
    let snapshot = active
        .session
        .as_ref()
        .filter(|_| active.latest == id)
        .and_then(|s| s.snapshot.get())
        .and_then(|r| r.as_ref().ok())
        .ok_or(EXPIRED)?;
    Ok(snapshot.stamps.clone())
}

pub(super) fn release(id: u64) -> Result<(), String> {
    let mut active = ACTIVE.lock().map_err(|e| e.to_string())?;
    if id >= active.latest {
        active.latest = id;
        if let Some(old) = active.session.take() {
            old.cancelled.store(true, Ordering::Relaxed);
        }
    }
    Ok(())
}
