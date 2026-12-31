//! Short-lived comparison audio. The normal queue, metadata and playback clock
//! stay attached to the paused main sink.
use super::{
    decoder_thread::{create_prefetch_source, PrefetchConsumerSource},
    output::OutputBackend,
    types::{AudioCommand, PlayerState},
};
use crate::music::utils::is_supported_library_extension;
use rodio::Sink;
use std::{fs::File, path::Path, time::Duration};
use tokio::sync::oneshot;

#[derive(serde::Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum Action {
    Play {
        path: String,
        position: Option<f64>,
        #[serde(default)]
        paused: bool,
    },
    Pause,
    Resume,
    Status,
    Stop,
}

pub enum Control {
    Play {
        source: Box<PrefetchConsumerSource>,
        offset: Duration,
        paused: bool,
    },
    Pause,
    Resume,
    Status,
    Stop,
}

#[derive(serde::Serialize)]
pub struct Status {
    position: f64,
    playing: bool,
    finished: bool,
}

pub struct Request {
    pub action: Control,
    pub reply: oneshot::Sender<Result<Status, String>>,
}

#[tauri::command]
pub async fn duplicate_audition(
    request: Action,
    state: tauri::State<'_, PlayerState>,
) -> Result<Status, String> {
    let control = match request {
        Action::Play {
            path,
            position,
            paused,
        } => {
            // Freeze the live position before opening the other version. A slow
            // seek must never block the main player's command thread.
            let previous = dispatch(&state, Control::Pause).await?;
            let offset = Duration::try_from_secs_f64(position.unwrap_or(previous.position))
                .map_err(|_| "无效的试听进度")?;
            let source = tauri::async_runtime::spawn_blocking(move || {
                let path = Path::new(&path);
                let ext = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or_default();
                if !path.is_absolute() || !is_supported_library_extension(&ext.to_lowercase()) {
                    return Err("请选择本地音频文件".to_string());
                }
                crate::music::files::require_regular_move_file(path)?;
                let file = File::open(path).map_err(|e| format!("无法读取文件：{e}"))?;
                create_prefetch_source(file, Some(offset), Duration::ZERO, None)
            })
            .await
            .map_err(|e| e.to_string())??;
            Control::Play {
                source: Box::new(source),
                offset,
                paused,
            }
        }
        Action::Pause => Control::Pause,
        Action::Resume => Control::Resume,
        Action::Status => Control::Status,
        Action::Stop => Control::Stop,
    };
    dispatch(&state, control).await
}

async fn dispatch(state: &PlayerState, action: Control) -> Result<Status, String> {
    let (reply, response) = oneshot::channel();
    state
        .tx
        .lock()
        .map_err(|_| "无法访问播放器")?
        .send(AudioCommand::Audition(Request { action, reply }))
        .map_err(|_| "播放器已关闭")?;
    response.await.map_err(|_| "播放器已关闭")?
}

pub(super) struct Audition {
    pub sink: Sink,
    offset: Duration,
}

impl Audition {
    fn position(&self) -> Duration {
        self.offset + self.sink.get_pos()
    }

    pub fn handle(
        active: &mut Option<Self>,
        action: Control,
        output: Option<&impl OutputBackend>,
        volume: f32,
        main_playing: bool,
    ) -> Result<Status, String> {
        if main_playing && matches!(action, Control::Play { .. } | Control::Resume) {
            return Err("主播放器正在播放，请暂停后再试听".into());
        }
        match action {
            Control::Play {
                source,
                offset,
                paused,
            } => {
                let output = output.ok_or("请检查共享模式下的音频输出设备")?;
                let sink = output.create_sink().map_err(|e| e.to_string())?;
                sink.set_volume(volume);
                if paused {
                    sink.pause();
                }
                sink.append(*source);
                *active = Some(Self { sink, offset });
            }
            Control::Stop => *active = None,
            Control::Pause => {
                if let Some(a) = active.as_ref() {
                    a.sink.pause();
                }
            }
            Control::Resume => {
                if let Some(a) = active.as_ref() {
                    a.sink.play();
                }
            }
            Control::Status => {}
        }
        if let Some(a) = active.as_ref().filter(|a| !a.sink.empty()) {
            return Ok(Status {
                position: a.position().as_secs_f64(),
                playing: !a.sink.is_paused(),
                finished: false,
            });
        }
        *active = None;
        Ok(Status {
            position: 0.0,
            playing: false,
            finished: true,
        })
    }
}
