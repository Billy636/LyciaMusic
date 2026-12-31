use crate::player::crossfade::CrossfadeHandle;
use crate::player::output::{OutputBackend, OutputError};
use cpal::traits::{DeviceTrait, HostTrait};
use rodio::{OutputStream, OutputStreamHandle, Sink};
use std::cell::RefCell;

pub(crate) struct SharedOutputBackend {
    stream: OutputStream,
    handle: OutputStreamHandle,
    active_device_name: String,
    pub(in crate::player) crossfade: RefCell<Option<CrossfadeHandle>>,
}

impl SharedOutputBackend {
    pub(crate) fn open(host: &cpal::Host, device_name: Option<&str>) -> Result<Self, OutputError> {
        if let Some(name) = device_name {
            if let Ok(mut devices) = host.output_devices() {
                if let Some(device) = devices.find(|d| d.name().map(|n| n == name).unwrap_or(false))
                {
                    if let Ok(output) = Self::from_device(&device, name.to_string()) {
                        return Ok(output);
                    }
                }
            }
        }

        let default_device = host
            .default_output_device()
            .ok_or(OutputError::DeviceUnavailable)?;
        let active_name = default_device
            .name()
            .map_err(|error| OutputError::Stream(error.to_string()))?;

        Self::from_device(&default_device, active_name)
    }

    fn from_device(device: &cpal::Device, active_device_name: String) -> Result<Self, OutputError> {
        let (stream, handle) = OutputStream::try_from_device(device)
            .map_err(|error| OutputError::Stream(error.to_string()))?;

        Ok(Self {
            stream,
            handle,
            active_device_name,
            crossfade: RefCell::new(None),
        })
    }

    pub(crate) fn sample_rate(&self) -> u32 {
        self.stream.sample_rate()
    }

    pub(crate) fn has_stream_error(&self) -> bool {
        self.stream.has_stream_error()
    }
}

impl OutputBackend for SharedOutputBackend {
    fn active_device_name(&self) -> &str {
        &self.active_device_name
    }

    fn create_sink(&self) -> Result<Sink, OutputError> {
        Sink::try_new(&self.handle).map_err(|error| OutputError::Sink(error.to_string()))
    }
}

pub(crate) fn progress_seconds_from_samples(samples: u64, rate: u32, channels: u32) -> f64 {
    if rate == 0 || channels == 0 {
        return 0.0;
    }

    samples as f64 / (rate as u64 * channels as u64) as f64
}
