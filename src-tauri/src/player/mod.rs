mod audition;
mod commands;
mod crossfade;
pub(crate) mod decoder_thread;
mod device;
mod downmix;
pub mod equalizer;
pub mod loudness;
mod output;
pub(crate) mod ring_buffer;
mod runtime;
mod spectrum;
mod types;
#[cfg(windows)]
pub(crate) use types::PlayerState;

pub use audition::duplicate_audition;
pub(crate) use commands::notify_audio_paths_relocated;
pub use commands::{
    get_audio_visualizer_samples, get_playback_progress, get_track_loudness_info, pause_audio,
    play_audio, prepare_crossfade, resume_audio, seek_audio, set_audio_visualizer_enabled,
    set_equalizer_settings, set_volume, stop_audio, update_loudness_settings,
    update_playback_metadata,
};
pub use device::{
    get_current_output_device, get_output_devices, set_audio_output_mode, set_output_device,
};
pub use runtime::init_player;
pub(crate) use types::AudioPathRelocation;
