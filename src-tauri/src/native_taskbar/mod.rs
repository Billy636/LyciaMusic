//! Native taskbar player. Only its UI thread owns HWND and COM resources.
#[cfg(windows)]
mod draw;
#[cfg(windows)]
mod graphics;
#[cfg(windows)]
mod model;
#[cfg(windows)]
mod window;

#[tauri::command]
pub async fn native_taskbar(
    window: tauri::Window,
    app: tauri::AppHandle,
    message: serde_json::Value,
) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("Only the main window can control the native taskbar".into());
    }
    #[cfg(windows)]
    {
        let cmd: model::Command = serde_json::from_value(message).map_err(|e| e.to_string())?;
        match cmd {
            model::Command::Open | model::Command::Close => {
                tauri::async_runtime::spawn_blocking(move || window::dispatch(app, cmd))
                    .await
                    .map_err(|e| e.to_string())?
            }
            _ => window::dispatch(app, cmd),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (message, app);
        Ok(false)
    }
}
