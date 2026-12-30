use crate::database::DbState;
use crate::music::scan_settings::{load_settings, LibraryScanSource};
use crate::music::scanner::apply_scan_changes;
use crate::music::types::Song;
use crate::player::decoder_thread::{create_prefetch_source, INITIAL_PREFETCH_TARGET_FRAMES};
use crate::player::equalizer::EqualizerSettings;
use crate::player::loudness::{
    calculate_playback_gain, get_song_loudness_record, process_song_on_play, LoudnessRecord,
};
use crate::player::types::{
    AudioCommand, AudioOutputMode, AudioPathRelocation, AudioSource, CrossfadePreparation,
    PlayerState, PreparedCrossfade, VISUALIZER_BAND_COUNT,
};
use crate::remote::cache::{
    ensure_cached_path, is_current_cached_audio, is_remote_uri, remote_playback_source,
    RemotePlaybackSource,
};
use crate::remote::repository::get_source_for_remote_uri;
use crate::remote::scanner::song_from_cached_remote_file;
use crate::remote::types::RemoteFileEntry;
use souvlaki::{MediaMetadata, MediaPlayback, MediaPosition};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{Emitter, Manager};

/// Call only after the filesystem move and database commit, with no DB lock held.
/// A stopped audio worker must not turn a successful move into a frontend failure.
pub(crate) fn notify_audio_paths_relocated(
    app: &tauri::AppHandle,
    relocation: AudioPathRelocation,
) {
    let Some(state) = app.try_state::<PlayerState>() else {
        eprintln!("Audio path relocation skipped: player state is unavailable");
        return;
    };
    let Ok(tx) = state.tx.lock() else {
        eprintln!("Audio path relocation skipped: player command lock is unavailable");
        return;
    };
    if let Err(error) = tx.send(AudioCommand::RelocatePaths(relocation)) {
        eprintln!("Failed to notify audio worker of moved files: {error}");
    }
}

const REMOTE_LYRICS_CACHE_READY_EVENT: &str = "remote-lyrics-cache-ready";

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct RemoteLyricsCacheReadyPayload {
    uri: String,
    song: Option<Song>,
}

fn normalize_cover_for_smtc(cover: &str) -> Option<String> {
    let trimmed = cover.trim();
    if trimmed.is_empty() {
        return None;
    }

    if trimmed.starts_with("file://")
        || trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.starts_with("data:")
    {
        return Some(trimmed.to_string());
    }

    let normalized = trimmed.replace('/', "\\");
    Some(format!("file://{normalized}"))
}

fn playback_gain(
    db: &DbState,
    path: &str,
    song_id: Option<i64>,
    volume_balance_enabled: Option<bool>,
    gain_offset_db: Option<f32>,
    prevent_clipping: Option<bool>,
) -> f32 {
    let (Some(id), Some(true)) = (song_id, volume_balance_enabled) else {
        return 1.0;
    };
    let Ok(conn) = db.conn.lock() else {
        return 1.0;
    };
    let Ok(record) = process_song_on_play(&conn, id, path) else {
        return 1.0;
    };
    calculate_playback_gain(
        &record,
        gain_offset_db.unwrap_or(0.0),
        prevent_clipping.unwrap_or(true),
    )
}

impl CrossfadePreparation {
    fn invalidate(&mut self) {
        self.revision = self.revision.wrapping_add(1);
        self.prepared = None;
    }
}

fn shared_output(state: &PlayerState) -> bool {
    state.output_status.lock().is_ok_and(|status| {
        status.requested_output_mode == AudioOutputMode::Shared
            && status.active_output_mode == AudioOutputMode::Shared
    })
}

#[tauri::command]
pub async fn prepare_crossfade(
    path: String,
    from_playback_id: u64,
    song_id: Option<i64>,
    volume_balance_enabled: Option<bool>,
    gain_offset_db: Option<f32>,
    prevent_clipping: Option<bool>,
    db_state: tauri::State<'_, DbState>,
    state: tauri::State<'_, PlayerState>,
) -> Result<bool, String> {
    // The queue can change without advancing playback. Only the latest request
    // for this playback ID may publish its decoder, including after cancellation.
    let revision = {
        let mut slot = state.prepared_crossfade.lock().map_err(|e| e.to_string())?;
        if state.playback_id.load(Ordering::Relaxed) != from_playback_id {
            return Ok(false);
        }
        slot.invalidate();
        if !slot.eligible || path.is_empty() || is_remote_uri(&path) {
            return Ok(false);
        }
        slot.revision
    };
    if !shared_output(&state) {
        return Ok(false);
    }

    let db = DbState {
        conn: db_state.conn.clone(),
    };
    let prepared = tauri::async_runtime::spawn_blocking(move || {
        let file = std::fs::File::open(&path).ok()?;
        let source = create_prefetch_source(file, None, Duration::ZERO, None).ok()?;
        // Match the normal decoder's initial priming target. A slow or failed
        // decoder must never trigger an early transition into silence.
        if source.available_samples()
            < INITIAL_PREFETCH_TARGET_FRAMES * usize::from(source.channels())
        {
            return None;
        }
        let volume_balance_gain = playback_gain(
            &db,
            &path,
            song_id,
            volume_balance_enabled,
            gain_offset_db,
            prevent_clipping,
        );
        Some(PreparedCrossfade {
            from_playback_id,
            path,
            source,
            volume_balance_gain,
        })
    })
    .await
    .map_err(|e| e.to_string())?;

    let Some(prepared) = prepared else {
        return Ok(false);
    };
    let mut slot = state.prepared_crossfade.lock().map_err(|e| e.to_string())?;
    if slot.revision != revision || state.playback_id.load(Ordering::Relaxed) != from_playback_id {
        return Ok(false);
    }
    slot.prepared = Some(prepared);
    Ok(true)
}

#[tauri::command]
pub async fn play_audio(
    path: String,
    title: String,
    artist: String,
    album: String,
    cover: String,
    duration: u32,
    duration_ms: Option<u64>,
    output_mode: AudioOutputMode,
    start_offset_ms: Option<u64>,
    cue_start_offset_ms: Option<u64>,
    song_id: Option<i64>,
    volume_balance_enabled: Option<bool>,
    gain_offset_db: Option<f32>,
    prevent_clipping: Option<bool>,
    fade_enabled: Option<bool>,
    from_playback_id: Option<u64>,
    crossfade_ms: Option<u64>,
    app: tauri::AppHandle,
    db_state: tauri::State<'_, DbState>,
    state: tauri::State<'_, PlayerState>,
) -> Result<u64, String> {
    let local_shared = output_mode == AudioOutputMode::Shared
        && cue_start_offset_ms.is_none()
        && !is_remote_uri(&path);
    let overlap = crossfade_ms.filter(|ms| (1..=12_000).contains(ms));
    let can_overlap = local_shared
        && start_offset_ms.unwrap_or(0) == 0
        && overlap.is_some()
        && shared_output(&state);
    let (playback_id, crossfade) = {
        let mut slot = state.prepared_crossfade.lock().map_err(|e| e.to_string())?;
        if let Some(expected) = from_playback_id {
            if !slot.eligible || state.playback_id.load(Ordering::Relaxed) != expected {
                return Err("交叉淡化请求已过期".to_string());
            }
        }
        let previous_id = state.playback_id.fetch_add(1, Ordering::Relaxed);
        let crossfade = if can_overlap && from_playback_id.is_some() {
            slot.prepared
                .take()
                .filter(|next| next.from_playback_id == previous_id && next.path == path)
                .zip(overlap)
        } else {
            None
        };
        slot.invalidate();
        slot.eligible = local_shared;
        (previous_id + 1, crossfade)
    };
    let cue_offset_ms = cue_start_offset_ms.unwrap_or(0);
    let initial_media_seconds = start_offset_ms
        .unwrap_or(cue_offset_ms)
        .saturating_sub(cue_offset_ms) as f64
        / 1000.0;
    let mut selected_output_mode = output_mode;
    let source = if is_remote_uri(&path) {
        match remote_playback_source(&db_state, &path)? {
            RemotePlaybackSource::Cached { path } => AudioSource::LocalFile(path),
            RemotePlaybackSource::Stream(stream) => {
                selected_output_mode = AudioOutputMode::Shared;
                schedule_remote_cache_after_half(
                    app.clone(),
                    db_state.conn.clone(),
                    state.progress.clone(),
                    state.playback_id.clone(),
                    playback_id,
                    stream.remote_uri.clone(),
                    duration,
                );
                AudioSource::RemoteWebDav(stream)
            }
        }
    } else {
        AudioSource::LocalFile(path.clone())
    };

    let volume_balance_gain = match &crossfade {
        Some((next, _)) => next.volume_balance_gain,
        None => playback_gain(
            &db_state,
            &path,
            song_id,
            volume_balance_enabled,
            gain_offset_db,
            prevent_clipping,
        ),
    };

    let normalized_cover = normalize_cover_for_smtc(&cover);
    let tx = state.tx.lock().map_err(|e| e.to_string())?;
    // A newer command may have won while fetching metadata or opening a stream.
    if state.playback_id.load(Ordering::Relaxed) != playback_id {
        return Ok(playback_id);
    }
    state
        .progress
        .cue_start_offset_ms
        .store(cue_offset_ms, Ordering::Relaxed);
    // Keep the initial SMTC update ordered before the worker's error update.
    // A decoder can fail as soon as Play is sent; it must not have its Stopped
    // state overwritten by the Playing initialization below.
    let mut controls_guard = state.controls.lock().ok();
    tx.send(AudioCommand::Play {
        fade_enabled: fade_enabled.unwrap_or(false),
        source,
        output_mode: selected_output_mode,
        start_offset_ms,
        volume_balance_gain,
        duration_ms,
        cue_start_offset_ms,
        playback_id,
        crossfade,
    })
    .map_err(|e| e.to_string())?;

    if let Some(controls) = controls_guard.as_mut() {
        if let Some(mc) = controls.as_mut() {
            let _ = mc.set_metadata(MediaMetadata {
                title: Some(&title),
                artist: Some(&artist),
                album: Some(&album),
                cover_url: normalized_cover.as_deref(),
                duration: if duration > 0 {
                    Some(Duration::from_secs(duration as u64))
                } else {
                    None
                },
            });
            let _ = mc.set_playback(MediaPlayback::Playing {
                progress: Some(MediaPosition(Duration::from_secs_f64(
                    initial_media_seconds,
                ))),
            });
        }
    }

    Ok(playback_id)
}

fn schedule_remote_cache_after_half(
    app: tauri::AppHandle,
    conn: std::sync::Arc<std::sync::Mutex<rusqlite::Connection>>,
    progress: std::sync::Arc<crate::player::types::SharedProgress>,
    playback_id: std::sync::Arc<std::sync::atomic::AtomicU64>,
    expected_playback_id: u64,
    remote_uri: String,
    duration: u32,
) {
    tauri::async_runtime::spawn(async move {
        let threshold = if duration > 0 {
            duration as f64 * 0.5
        } else {
            30.0
        };
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            if playback_id.load(Ordering::Relaxed) != expected_playback_id {
                return;
            }

            let rate = progress.sample_rate.load(Ordering::Relaxed);
            let channels = progress.channels.load(Ordering::Relaxed);
            if rate == 0 || channels == 0 {
                continue;
            }

            let samples = progress.samples_played.load(Ordering::Relaxed);
            let seconds = samples as f64 / (rate as f64 * channels as f64);
            if seconds >= threshold {
                let db_state = DbState { conn };
                if let Ok(cache_path) = ensure_cached_path(&app, &db_state, &remote_uri).await {
                    let song =
                        update_cached_remote_audio_metadata(&db_state, &remote_uri, &cache_path);
                    let _ = app.emit(
                        REMOTE_LYRICS_CACHE_READY_EVENT,
                        RemoteLyricsCacheReadyPayload {
                            uri: remote_uri.clone(),
                            song,
                        },
                    );
                }
                return;
            }
        }
    });
}

fn update_cached_remote_audio_metadata(
    db_state: &DbState,
    remote_uri: &str,
    cache_path: &str,
) -> Option<Song> {
    let (source, remote_path, etag, stored_remote_uri) = {
        let conn = db_state.conn.lock().ok()?;
        get_source_for_remote_uri(&conn, remote_uri).ok()?
    };
    let normalized_uri = stored_remote_uri.unwrap_or_else(|| remote_uri.to_string());
    let file_size = std::fs::metadata(cache_path)
        .map(|metadata| metadata.len())
        .unwrap_or(0);
    let file_name = remote_path
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .filter(|value| !value.is_empty())
        .unwrap_or(&remote_path)
        .to_string();
    let remote_file = RemoteFileEntry {
        remote_path,
        name: file_name,
        size: file_size,
        etag,
        modified_at: None,
        is_dir: false,
    };
    let Some(mut song) = song_from_cached_remote_file(&source, &remote_file, Path::new(cache_path))
    else {
        return None;
    };
    if song.path != normalized_uri {
        return None;
    }
    let mut conn = db_state.conn.lock().ok()?;
    if !is_current_cached_audio(&conn, &normalized_uri, Path::new(cache_path)).ok()? {
        return None;
    }
    // Read the latest user edits and thumbnail after parsing, while the lock
    // still protects both the version check and the metadata update.
    let (id, added_at, thumbnail, artist_override) = conn
        .query_row(
            "SELECT id, added_at, cover_thumb_path, artist_credit_override
             FROM songs WHERE path = ?1",
            [&normalized_uri],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get::<_, Option<i64>>(1)?
                        .and_then(|time| time.try_into().ok()),
                    row.get(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            },
        )
        .ok()?;
    song.id = Some(id);
    song.added_at = added_at;
    song.cover_thumb_path = thumbnail;
    song.artist_credit_override = artist_override
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .ok()?;
    let settings = load_settings(
        &conn,
        &LibraryScanSource::Remote {
            source_id: source.id,
        },
    )
    .ok()?;
    settings
        .artist_rules
        .compile()
        .ok()?
        .apply_remote(&mut song);
    apply_scan_changes(&mut conn, &[], std::slice::from_ref(&song), &[], None).ok()?;
    Some(song)
}

#[tauri::command]
pub fn update_playback_metadata(
    title: String,
    artist: String,
    album: String,
    cover: String,
    duration: u32,
    is_playing: bool,
    state: tauri::State<PlayerState>,
) -> Result<(), String> {
    let normalized_cover = normalize_cover_for_smtc(&cover);
    if let Ok(mut controls) = state.controls.lock() {
        if let Some(mc) = controls.as_mut() {
            let _ = mc.set_metadata(MediaMetadata {
                title: Some(&title),
                artist: Some(&artist),
                album: Some(&album),
                cover_url: normalized_cover.as_deref(),
                duration: if duration > 0 {
                    Some(Duration::from_secs(duration as u64))
                } else {
                    None
                },
            });
            let _ = mc.set_playback(if is_playing {
                MediaPlayback::Playing {
                    progress: Some(MediaPosition(Duration::from_secs_f64(
                        state.progress.media_seconds(),
                    ))),
                }
            } else {
                MediaPlayback::Paused {
                    progress: Some(MediaPosition(Duration::from_secs_f64(
                        state.progress.media_seconds(),
                    ))),
                }
            });
        }
    }

    Ok(())
}

#[tauri::command]
pub fn pause_audio(
    fade_enabled: Option<bool>,
    state: tauri::State<PlayerState>,
) -> Result<(), String> {
    let tx = state.tx.lock().map_err(|e| e.to_string())?;
    tx.send(AudioCommand::Pause {
        fade_enabled: fade_enabled.unwrap_or(false),
    })
    .map_err(|e| e.to_string())?;
    if let Ok(mut controls) = state.controls.lock() {
        if let Some(mc) = controls.as_mut() {
            let _ = mc.set_playback(MediaPlayback::Paused {
                progress: Some(MediaPosition(Duration::from_secs_f64(
                    state.progress.media_seconds(),
                ))),
            });
        }
    }
    Ok(())
}

#[tauri::command]
pub fn stop_audio(state: tauri::State<PlayerState>) -> Result<(), String> {
    let tx = state.tx.lock().map_err(|e| e.to_string())?;
    {
        let mut slot = state.prepared_crossfade.lock().map_err(|e| e.to_string())?;
        state.playback_id.fetch_add(1, Ordering::Relaxed);
        slot.invalidate();
        slot.eligible = false;
    }
    tx.send(AudioCommand::Stop).map_err(|e| e.to_string())?;
    if let Ok(mut controls) = state.controls.lock() {
        if let Some(mc) = controls.as_mut() {
            let _ = mc.set_playback(MediaPlayback::Stopped);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn resume_audio(
    fade_enabled: Option<bool>,
    state: tauri::State<PlayerState>,
) -> Result<(), String> {
    let tx = state.tx.lock().map_err(|e| e.to_string())?;
    tx.send(AudioCommand::Resume {
        fade_enabled: fade_enabled.unwrap_or(false),
    })
    .map_err(|e| e.to_string())?;
    if let Ok(mut controls) = state.controls.lock() {
        if let Some(mc) = controls.as_mut() {
            let _ = mc.set_playback(MediaPlayback::Playing {
                progress: Some(MediaPosition(Duration::from_secs_f64(
                    state.progress.media_seconds(),
                ))),
            });
        }
    }
    Ok(())
}

#[tauri::command]
pub fn seek_audio(
    time: f64,
    is_playing: bool,
    request_id: u64,
    state: tauri::State<PlayerState>,
) -> Result<(), String> {
    state
        .prepared_crossfade
        .lock()
        .map_err(|e| e.to_string())?
        .invalidate();
    let sanitized_time = if time.is_finite() && time >= 0.0 {
        time
    } else {
        0.0
    };

    let tx = state.tx.lock().map_err(|e| e.to_string())?;
    tx.send(AudioCommand::Seek {
        time: sanitized_time,
        is_playing,
        request_id,
        // Only the in-flight command keeps a return path to the player thread.
        #[cfg(target_os = "windows")]
        reply: tx.clone(),
    })
    .map_err(|e| e.to_string())?;

    if let Ok(mut controls) = state.controls.lock() {
        if let Some(mc) = controls.as_mut() {
            let progress = MediaPosition(Duration::from_secs_f64(
                state.progress.media_seconds_from_absolute(sanitized_time),
            ));
            if is_playing {
                let _ = mc.set_playback(MediaPlayback::Playing {
                    progress: Some(progress),
                });
            } else {
                let _ = mc.set_playback(MediaPlayback::Paused {
                    progress: Some(progress),
                });
            }
        }
    }

    Ok(())
}

#[tauri::command]
pub fn set_volume(volume: f32, state: tauri::State<PlayerState>) -> Result<(), String> {
    let tx = state.tx.lock().map_err(|e| e.to_string())?;
    tx.send(AudioCommand::SetVolume(volume))
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn get_playback_progress(state: tauri::State<PlayerState>) -> f64 {
    state.progress.absolute_seconds()
}

#[tauri::command]
pub fn get_audio_visualizer_samples(state: tauri::State<PlayerState>) -> Vec<f32> {
    let visualizer = &state.progress.visualizer;
    let sample_rate = state.progress.sample_rate.load(Ordering::Relaxed);
    state
        .visualizer_analysis
        .lock()
        .map(|mut analyzer| analyzer.bands_for(visualizer, sample_rate).to_vec())
        .unwrap_or_else(|_| vec![0.0; VISUALIZER_BAND_COUNT])
}

#[tauri::command]
pub fn set_audio_visualizer_enabled(enabled: bool, state: tauri::State<PlayerState>) {
    state.progress.visualizer.set_enabled(enabled);
}

#[tauri::command]
pub async fn get_track_loudness_info(
    song_id: i64,
    db_state: tauri::State<'_, DbState>,
) -> Result<Option<LoudnessRecord>, String> {
    let conn = db_state.conn.lock().map_err(|e| e.to_string())?;
    get_song_loudness_record(&conn, song_id)
}

#[tauri::command]
pub async fn update_loudness_settings(
    enabled: bool,
    song_id: Option<i64>,
    song_path: Option<String>,
    gain_offset_db: f32,
    prevent_clipping: bool,
    db_state: tauri::State<'_, DbState>,
    state: tauri::State<'_, PlayerState>,
) -> Result<(), String> {
    let mut target_gain = 1.0;
    if enabled {
        if let (Some(s_id), Some(path)) = (song_id, song_path.as_deref()) {
            if let Ok(mut conn) = db_state.conn.lock() {
                if let Ok(record) = process_song_on_play(&mut conn, s_id, path) {
                    target_gain =
                        calculate_playback_gain(&record, gain_offset_db, prevent_clipping);
                }
            }
        }
    }

    let tx = state.tx.lock().map_err(|e| e.to_string())?;
    tx.send(AudioCommand::SetVolumeBalance {
        enabled,
        target_gain,
    })
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn set_equalizer_settings(
    enabled: bool,
    preamp: f32,
    gains: Vec<f32>,
    state: tauri::State<'_, PlayerState>,
) -> Result<(), String> {
    // 1. 严格入参校验：长度必须等于 10
    if gains.len() != 10 {
        return Err(format!("均衡器频段数量错误，期望 10，实际 {}", gains.len()));
    }

    // 2. 校验浮点数有限性，严禁 NaN / Inf
    if !preamp.is_finite() {
        return Err("Preamp 增益必须为有限浮点数，严禁 NaN/Inf".to_string());
    }
    for (i, &gain) in gains.iter().enumerate() {
        if !gain.is_finite() {
            return Err(format!("频段 {} 增益必须为有限浮点数，严禁 NaN/Inf", i));
        }
    }

    // 3. 数值 Clamp
    let preamp_clamped = preamp.clamp(-12.0, 12.0);
    let mut gains_clamped = [0.0; 10];
    for i in 0..10 {
        gains_clamped[i] = gains[i].clamp(-12.0, 12.0);
    }

    // 4. 发送指令
    let tx = state.tx.lock().map_err(|e| e.to_string())?;
    let settings = EqualizerSettings {
        enabled,
        preamp: preamp_clamped,
        gains: gains_clamped,
    };

    tx.send(AudioCommand::SetEqualizerSettings { settings })
        .map_err(|e| e.to_string())?;

    Ok(())
}
