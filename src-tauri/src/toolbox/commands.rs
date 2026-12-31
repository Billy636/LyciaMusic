use super::{
    rename::RenameBatch, PreviewRequest, RenameApplyResult, RenameOperation, ToolboxPreviewItem,
};
use crate::database::DbState;
use crate::music::utils::is_supported_library_extension;
use crate::player::{notify_audio_paths_relocated, AudioPathRelocation};
use std::path::Path;
use tauri::{AppHandle, State};

#[tauri::command]
pub async fn preview_toolbox(
    root_path: String,
    config: PreviewRequest,
    session_id: u64,
    reuse: bool,
) -> Result<Vec<ToolboxPreviewItem>, String> {
    super::preview::preview(session_id, root_path, config, reuse).await
}

#[tauri::command]
pub async fn release_toolbox_preview(session_id: u64) -> Result<(), String> {
    super::preview::release(session_id)
}

async fn run_batch(app: AppHandle, batch: RenameBatch) -> Result<RenameApplyResult, String> {
    let result = tauri::async_runtime::spawn_blocking(move || super::apply_rename(batch))
        .await
        .map_err(|error| error.to_string())??;
    if !result.moved_paths.is_empty() {
        let paths = result
            .moved_paths
            .iter()
            .map(|entry| (entry.old_path.clone(), entry.new_path.clone()))
            .collect();
        notify_audio_paths_relocated(&app, AudioPathRelocation::Files(paths));
    }
    Ok(result)
}

#[tauri::command]
pub async fn apply_rename(
    operations: Vec<RenameOperation>,
    session_id: u64,
    db_state: State<'_, DbState>,
    app: AppHandle,
) -> Result<RenameApplyResult, String> {
    for op in &operations {
        let path = Path::new(&op.original_path);
        if !path.is_absolute()
            || !path.extension().is_some_and(|ext| {
                is_supported_library_extension(&ext.to_string_lossy().to_ascii_lowercase())
            })
        {
            return Err(format!("只能整理本地音频文件：{}", op.original_path));
        }
    }
    run_batch(
        app,
        RenameBatch {
            operations,
            expected: Some(super::preview::expected_stamps(session_id)?),
            db: Some(db_state.conn.clone()),
            undo_token: None,
        },
    )
    .await
}

#[tauri::command]
pub async fn undo_toolbox_rename(
    token: String,
    db_state: State<'_, DbState>,
    app: AppHandle,
) -> Result<RenameApplyResult, String> {
    run_batch(
        app,
        RenameBatch {
            operations: Vec::new(),
            expected: None,
            db: Some(db_state.conn.clone()),
            undo_token: Some(token),
        },
    )
    .await
}
