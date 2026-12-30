//! One stream and one EQ/volume/clip-guard chain, with independent track clocks.
use super::decoder_thread::PrefetchConsumerSource;
use super::loudness::{VolumeNormalizer, VolumeNormalizerHandle};
use super::types::{PreparedCrossfade, SharedProgress};
use rodio::{SampleRateConverter, Source};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::Arc;
use std::time::Duration;

struct Track {
    audio: SampleRateConverter<VolumeNormalizer<PrefetchConsumerSource>>,
    samples: Arc<AtomicU64>,
    rate: u32,
    published: u64,
}

impl Track {
    fn new(
        source: PrefetchConsumerSource,
        gain: f32,
        output_rate: u32,
    ) -> (Self, VolumeNormalizerHandle) {
        let samples = Arc::new(AtomicU64::new(0));
        let rate = source.sample_rate();
        let (normalized, handle) =
            VolumeNormalizer::new(source.with_progress(samples.clone()), gain, 100);
        // Convert each decoder once, continuously, to the actual device format.
        // The first track's rate must not constrain the rest of the queue.
        let audio = SampleRateConverter::new(
            normalized,
            cpal::SampleRate(rate),
            cpal::SampleRate(output_rate),
            2,
        );
        (
            Self {
                audio,
                samples,
                rate,
                published: 0,
            },
            handle,
        )
    }

    fn advance_clock(&mut self, progress: &SharedProgress, output_rate: u32) {
        // Count real decoded PCM only, excluding underrun silence. Add deltas
        // so a retiring sink cannot overwrite a new track's absolute position.
        let samples = self.samples.load(Ordering::Relaxed);
        let position = (samples as f64 * f64::from(output_rate) / f64::from(self.rate)) as u64;
        progress
            .samples_played
            .fetch_add(position - self.published, Ordering::Relaxed);
        self.published = position;
    }
}

struct Transition {
    next: Track,
    frames: u64,
    accepted: SyncSender<u64>,
}

pub(super) struct CrossfadeHandle {
    sender: SyncSender<Transition>,
    output_rate: u32,
    pub duration: Option<Duration>,
}

impl CrossfadeHandle {
    pub fn start(
        &mut self,
        next: PreparedCrossfade,
        milliseconds: u64,
        progress: &SharedProgress,
    ) -> Option<VolumeNormalizerHandle> {
        let duration = next.source.decoded_duration();
        let (next, handle) = Track::new(next.source, next.volume_balance_gain, self.output_rate);
        let frames = (milliseconds * u64::from(self.output_rate) / 1000).max(1);
        let (accepted, ack) = sync_channel(1);
        self.sender
            .try_send(Transition {
                next,
                frames,
                accepted,
            })
            .ok()?;
        // Only the command worker waits. A retired/empty sink must not cause a
        // spurious playback-started event or skip the incoming song.
        let previous_samples = ack.recv_timeout(Duration::from_millis(150)).ok()?;
        progress
            .samples_played
            .fetch_sub(previous_samples, Ordering::Relaxed);
        self.duration = duration;
        Some(handle)
    }
}

struct Overlap {
    previous: Track,
    frames: u64,
    elapsed: u64,
    gains: (f32, f32),
}

pub(super) struct CrossfadeSource {
    current: Track,
    overlap: Option<Overlap>,
    receiver: Receiver<Transition>,
    output_rate: u32,
    progress: Arc<SharedProgress>,
    sample_index: u64,
}

impl CrossfadeSource {
    pub fn new(
        source: PrefetchConsumerSource,
        gain: f32,
        output_rate: u32,
        progress: Arc<SharedProgress>,
    ) -> (Self, CrossfadeHandle, VolumeNormalizerHandle) {
        let duration = source.decoded_duration();
        let (current, normalizer) = Track::new(source, gain, output_rate);
        let (sender, receiver) = sync_channel(1);
        let handle = CrossfadeHandle {
            sender,
            output_rate,
            duration,
        };
        let source = Self {
            current,
            overlap: None,
            receiver,
            output_rate,
            progress,
            sample_index: 0,
        };
        (source, handle, normalizer)
    }

    fn take_transition(&mut self) -> bool {
        let Ok(change) = self.receiver.try_recv() else {
            return false;
        };
        let position = self.progress.samples_played.load(Ordering::Relaxed);
        if change.accepted.try_send(position).is_err() {
            return false;
        }
        let previous = std::mem::replace(&mut self.current, change.next);
        self.overlap = Some(Overlap {
            previous,
            frames: change.frames,
            elapsed: 0,
            gains: (0.0, 1.0),
        });
        true
    }
}

impl Iterator for CrossfadeSource {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        // Consume the prepared source on a stereo frame boundary (~1.5 ms).
        if self.sample_index % 128 == 0 {
            self.current.advance_clock(&self.progress, self.output_rate);
            self.take_transition();
        }
        let sample = match self.current.audio.next() {
            Some(value) => value,
            None => {
                self.current.advance_clock(&self.progress, self.output_rate);
                if !self.take_transition() {
                    return None;
                }
                self.overlap = None;
                self.current.audio.next()?
            }
        };
        self.sample_index += 1;
        let Some(fade) = self.overlap.as_mut() else {
            return Some(sample);
        };
        let Some(previous) = fade.previous.audio.next() else {
            self.overlap = None;
            return Some(sample);
        };
        // Each left/right pair uses the same equal-power gains.
        if self.sample_index % 2 == 1 {
            fade.elapsed += 1;
            let t = fade.elapsed as f32 / fade.frames as f32;
            fade.gains = (std::f32::consts::FRAC_PI_2 * t).sin_cos();
        }
        let mixed = sample * fade.gains.0 + previous * fade.gains.1;
        if self.sample_index % 2 == 0 && fade.elapsed >= fade.frames {
            self.overlap = None;
        }
        Some(mixed)
    }
}

impl Source for CrossfadeSource {
    fn channels(&self) -> u16 {
        2
    }
    fn sample_rate(&self) -> u32 {
        self.output_rate
    }
    fn current_frame_len(&self) -> Option<usize> {
        None
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}
