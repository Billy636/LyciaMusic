use super::{LIBRARY_SCAN_BATCH_EVENT, LIBRARY_SCAN_PROGRESS_EVENT, PROGRESS_EMIT_INTERVAL_MS};
use crate::music::types::Song;
use serde::Serialize;
use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

#[derive(Clone, Serialize)]
#[serde(rename_all = "snake_case")]
struct ScanProgressPayload {
    phase: &'static str,
    current: usize,
    total: usize,
    folder_path: String,
    folder_index: usize,
    folder_total: usize,
    message: Option<String>,
    done: bool,
    failed: bool,
    warnings: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "snake_case")]
struct ScanBatchPayload {
    added_paths: Vec<String>,
    updated_paths: Vec<String>,
    deleted_paths: Vec<String>,
    excluded_paths: Vec<String>,
    folder_path: String,
    folder_index: usize,
    folder_total: usize,
}

pub(super) enum ScanChange<'a> {
    Added(&'a [Song]),
    Updated(&'a [Song]),
    Deleted(&'a [String]),
}

#[derive(Default)]
struct PendingBatch {
    added_paths: Vec<String>,
    updated_paths: Vec<String>,
    deleted_paths: Vec<String>,
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u128::from(u64::MAX)) as u64
}

#[derive(Clone)]
pub(crate) struct ScanProgressReporter {
    app: AppHandle,
    folder_path: String,
    folder_index: usize,
    folder_total: usize,
    parse_processed: Arc<AtomicUsize>,
    last_emit_ms: Arc<AtomicU64>,
    pending_batch: Arc<Mutex<PendingBatch>>,
    last_batch_emit_ms: Arc<AtomicU64>,
    excluded_paths: Arc<Mutex<HashSet<String>>>,
}

impl ScanProgressReporter {
    pub(super) fn new(
        app: AppHandle,
        folder_path: String,
        folder_index: usize,
        folder_total: usize,
    ) -> Self {
        Self {
            app,
            folder_path,
            folder_index,
            folder_total,
            parse_processed: Arc::new(AtomicUsize::new(0)),
            last_emit_ms: Arc::new(AtomicU64::new(0)),
            pending_batch: Arc::new(Mutex::new(PendingBatch::default())),
            last_batch_emit_ms: Arc::new(AtomicU64::new(0)),
            excluded_paths: Arc::new(Mutex::new(HashSet::new())),
        }
    }

    fn emit(
        &self,
        phase: &'static str,
        current: usize,
        total: usize,
        message: Option<String>,
        done: bool,
        failed: bool,
    ) {
        let _ = self.app.emit(
            LIBRARY_SCAN_PROGRESS_EVENT,
            ScanProgressPayload {
                phase,
                current,
                total,
                folder_path: self.folder_path.clone(),
                folder_index: self.folder_index,
                folder_total: self.folder_total,
                message,
                done,
                failed,
                warnings: Vec::new(),
            },
        );
    }

    pub(super) fn emit_collecting(&self, current: usize, total: usize, message: Option<String>) {
        self.emit("collecting", current, total, message, false, false);
    }

    pub(super) fn start_parsing(&self, total: usize) {
        self.parse_processed.store(0, Ordering::Relaxed);
        self.last_emit_ms.store(0, Ordering::Relaxed);
        self.emit(
            "parsing",
            0,
            total,
            Some(format!("正在解析 {} 首歌曲", total)),
            false,
            false,
        );
    }

    pub(super) fn advance_parsing(&self, total: usize) {
        let processed = self.parse_processed.fetch_add(1, Ordering::Relaxed) + 1;
        let now = now_millis();
        let last = self.last_emit_ms.load(Ordering::Relaxed);
        let should_emit = processed == total
            || processed == 1
            || processed % 25 == 0
            || now.saturating_sub(last) >= PROGRESS_EMIT_INTERVAL_MS;

        if should_emit {
            self.last_emit_ms.store(now, Ordering::Relaxed);
            self.emit(
                "parsing",
                processed,
                total,
                Some(format!("已解析 {processed}/{total} 首歌曲")),
                false,
                false,
            );
        }
    }

    pub(super) fn emit_writing(&self, current: usize, total: usize) {
        self.emit(
            "writing",
            current,
            total,
            Some(format!("正在写入数据库 {current}/{total}")),
            false,
            false,
        );
    }

    fn flush_batch_internal(&self, now: u64) {
        let PendingBatch {
            added_paths,
            updated_paths,
            deleted_paths,
        } = self
            .pending_batch
            .lock()
            .map(|mut batch| std::mem::take(&mut *batch))
            .unwrap_or_default();

        if added_paths.is_empty() && updated_paths.is_empty() && deleted_paths.is_empty() {
            return;
        }

        self.last_batch_emit_ms.store(now, Ordering::Relaxed);

        let excluded_paths = self
            .excluded_paths
            .lock()
            .map(|excluded| {
                deleted_paths
                    .iter()
                    .filter(|path| excluded.contains(*path))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        let _ = self.app.emit(
            LIBRARY_SCAN_BATCH_EVENT,
            ScanBatchPayload {
                added_paths,
                updated_paths,
                deleted_paths,
                excluded_paths,
                folder_path: self.folder_path.clone(),
                folder_index: self.folder_index,
                folder_total: self.folder_total,
            },
        );
    }

    pub(super) fn set_excluded_paths(&self, paths: &[String]) {
        if let Ok(mut excluded) = self.excluded_paths.lock() {
            excluded.extend(paths.iter().cloned());
        }
    }

    pub(super) fn emit_complete(&self, total_songs: usize, warnings: &[String]) {
        self.flush_batch_internal(now_millis());
        let summary = if warnings.is_empty() {
            format!("已完成扫描，共 {total_songs} 首歌曲")
        } else {
            format!(
                "已完成扫描，共 {total_songs} 首歌曲；已跳过 {} 个无效或不可读取的 CUE",
                warnings.len()
            )
        };
        let _ = self.app.emit(
            LIBRARY_SCAN_PROGRESS_EVENT,
            ScanProgressPayload {
                phase: "complete",
                current: total_songs,
                total: total_songs,
                folder_path: self.folder_path.clone(),
                folder_index: self.folder_index,
                folder_total: self.folder_total,
                message: Some(summary),
                done: self.folder_index >= self.folder_total,
                failed: false,
                warnings: warnings.to_vec(),
            },
        );
    }

    pub(super) fn emit_error(&self, message: String) {
        self.flush_batch_internal(now_millis());
        let last = self.folder_index >= self.folder_total;
        self.emit("error", 0, 0, Some(message), last, last);
    }

    pub(super) fn emit_batch(&self, change: ScanChange<'_>) {
        // Keep only committed paths across the throttle interval.
        if let Ok(mut batch) = self.pending_batch.lock() {
            match change {
                ScanChange::Added(songs) => {
                    batch
                        .added_paths
                        .extend(songs.iter().map(|song| song.path.clone()));
                }
                ScanChange::Updated(songs) => {
                    batch
                        .updated_paths
                        .extend(songs.iter().map(|song| song.path.clone()));
                }
                ScanChange::Deleted(paths) => batch.deleted_paths.extend_from_slice(paths),
            }
        }

        let now = now_millis();
        let last = self.last_batch_emit_ms.load(Ordering::Relaxed);
        if now.saturating_sub(last) >= PROGRESS_EMIT_INTERVAL_MS {
            self.flush_batch_internal(now);
        }
    }
}
