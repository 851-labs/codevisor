use super::{
    Event, PACKET_FRAMES, Packet, RATE,
    buffer::{Buffer, Samples},
};
use anyhow::{Context, Result, bail, ensure};
use cpal::{
    Device, FromSample, SampleFormat, SizedSample, Stream, StreamConfig,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use opus_decoder::OpusDecoder;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicU8, Ordering},
};
use tokio::sync::mpsc;

pub(super) struct Output {
    pub packets: mpsc::Receiver<Packet>,
    pub events: mpsc::Sender<Event>,
    pub volume: Arc<AtomicU8>,
}

impl Output {
    pub fn run(mut self) -> Result<()> {
        if self.packets.is_closed() {
            return Ok(());
        }
        let mut decoder = Decoder::new()?;
        let buffer = Arc::new(Mutex::new(Buffer::new()));
        let stream = self.open(buffer.clone())?;
        stream.play()?;
        self.events
            .try_send(Event::Ready)
            .map_err(|_| anyhow::anyhow!("Viewer stopped"))?;
        while let Some(packet) = self.packets.blocking_recv() {
            if self.packets.is_closed() {
                break;
            }
            if let Some((missing, samples)) = decoder.decode(packet) {
                buffer.lock().unwrap().push(missing, samples);
            }
        }
        Ok(())
    }

    fn open(&self, buffer: Arc<Mutex<Buffer>>) -> Result<Stream> {
        let device = cpal::default_host()
            .default_output_device()
            .context("No audio output")?;
        let supported = device.default_output_config()?;
        let config = supported.config();
        ensure!(config.channels > 0 && (8_000..=384_000).contains(&config.sample_rate.0));
        match supported.sample_format() {
            SampleFormat::F32 => self.build::<f32>(&device, &config, buffer),
            SampleFormat::F64 => self.build::<f64>(&device, &config, buffer),
            SampleFormat::I16 => self.build::<i16>(&device, &config, buffer),
            SampleFormat::I24 => self.build::<cpal::I24>(&device, &config, buffer),
            SampleFormat::I32 => self.build::<i32>(&device, &config, buffer),
            SampleFormat::U16 => self.build::<u16>(&device, &config, buffer),
            _ => bail!("Unsupported audio output format"),
        }
    }

    fn build<T: SizedSample + FromSample<f32>>(
        &self,
        device: &Device,
        config: &StreamConfig,
        buffer: Arc<Mutex<Buffer>>,
    ) -> Result<Stream> {
        let events = self.events.clone();
        let volume = self.volume.clone();
        let channels = usize::from(config.channels);
        let rate = config.sample_rate.0;
        Ok(device.build_output_stream(
            config,
            move |output: &mut [T], _| {
                let gain = f32::from(volume.load(Ordering::Relaxed)) / 100.;
                if let Ok(mut buffer) = buffer.try_lock() {
                    buffer.render(output, channels, rate, gain);
                } else {
                    output.fill(T::EQUILIBRIUM);
                }
            },
            move |_| {
                let _ = events.try_send(Event::Failed);
            },
            None,
        )?)
    }
}

pub(super) struct Decoder {
    opus: OpusDecoder,
    samples: Samples,
    next: Option<u32>,
}

impl Decoder {
    pub fn new() -> Result<Self> {
        Ok(Self {
            opus: OpusDecoder::new(RATE, 2)?,
            samples: [0.; PACKET_FRAMES * 2],
            next: None,
        })
    }

    pub fn decode(&mut self, packet: Packet) -> Option<(usize, &Samples)> {
        let missing = packet
            .sequence
            .wrapping_sub(self.next.unwrap_or(packet.sequence));
        if missing >= 1 << 31 {
            return None;
        }
        if self
            .opus
            .decode_float(&packet.payload, &mut self.samples, false)
            .ok()?
            != PACKET_FRAMES
        {
            return None;
        }
        self.next = Some(packet.sequence.wrapping_add(1));
        Some((missing as usize, &self.samples))
    }
}
