use anyhow::{ensure, Context, Result};
use cpal::{
    traits::{DeviceTrait, HostTrait, StreamTrait},
    FromSample, SizedSample,
};
use std::collections::VecDeque;
use std::sync::{
    atomic::{AtomicU8, Ordering},
    mpsc::{sync_channel, SyncSender},
    Arc, Mutex,
};
use tokio::sync::mpsc::Sender;

const RATE: u32 = 48_000;
const SAMPLES: usize = 960 * 2;

enum Phase {
    Buffering,
    Playing,
}
struct Queue {
    samples: VecDeque<f32>,
    phase: Phase,
}
impl Queue {
    fn new() -> Self {
        Self {
            samples: VecDeque::with_capacity(SAMPLES * 10),
            phase: Phase::Buffering,
        }
    }
    fn append(&mut self, data: &[f32]) {
        if self.samples.len() + data.len() > 10 * SAMPLES {
            self.samples.drain(..self.samples.len() - 2 * SAMPLES);
        }
        self.samples.extend(data);
        if self.samples.len() >= 3 * SAMPLES {
            self.phase = Phase::Playing;
        }
    }
    fn render<T: FromSample<f32>>(&mut self, out: &mut [T], volume: u8) {
        if volume == 0 {
            self.samples.clear();
            self.phase = Phase::Buffering;
        }
        let gain = f32::from(volume.min(100)) / 100.;
        for sample in out {
            let value = match self.phase {
                Phase::Buffering => 0.,
                Phase::Playing => self.samples.pop_front().unwrap_or_else(|| {
                    self.phase = Phase::Buffering;
                    0.
                }),
            };
            *sample = T::from_sample_(value * gain);
        }
    }
}

struct Decoder {
    opus: opus::Decoder,
    last: Option<u32>,
}
impl Decoder {
    fn new() -> Result<Self> {
        Ok(Self {
            opus: opus::Decoder::new(RATE, opus::Channels::Stereo)?,
            last: None,
        })
    }
    fn decode(&mut self, packet: &[u8], out: &mut [f32; SAMPLES]) -> Result<()> {
        ensure!((17..=4096).contains(&packet.len()) && packet[..2] == [1, 2]);
        let seq = u32::from_be_bytes(packet[2..6].try_into()?);
        if let Some(last) = self.last {
            ensure!((1..0x80000000).contains(&seq.wrapping_sub(last)));
        }
        let frames = u16::from_be_bytes(packet[14..16].try_into()?);
        ensure!(frames == 960 && self.opus.decode_float(&packet[16..], out, false)? == 960);
        self.last = Some(seq);
        Ok(())
    }
}

fn output<T: SizedSample + FromSample<f32>>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    queue: Arc<Mutex<Queue>>,
    volume: Arc<AtomicU8>,
    events: Sender<Vec<u8>>,
) -> Result<cpal::Stream> {
    let stream = device.build_output_stream(
        config,
        move |out: &mut [T], _| {
            if let Ok(mut q) = queue.try_lock() {
                q.render(out, volume.load(Ordering::Relaxed))
            } else {
                out.fill(T::from_sample_(0.))
            }
        },
        move |_| {
            let _ = events.try_send(vec![11]);
        },
        None,
    )?;
    stream.play()?;
    Ok(stream)
}

fn play(
    rx: std::sync::mpsc::Receiver<Vec<u8>>,
    volume: Arc<AtomicU8>,
    events: Sender<Vec<u8>>,
    first: Vec<u8>,
) -> Result<()> {
    let queue = Arc::new(Mutex::new(Queue::new()));
    let mut decoder = Decoder::new()?;
    let device = cpal::default_host()
        .default_output_device()
        .context("no output")?;
    let config = device
        .supported_output_configs()?
        .find(|c| {
            c.channels() == 2
                && c.min_sample_rate().0 <= RATE
                && RATE <= c.max_sample_rate().0
                && matches!(
                    c.sample_format(),
                    cpal::SampleFormat::F32 | cpal::SampleFormat::I16
                )
        })
        .context("no 48 kHz stereo output")?
        .with_sample_rate(cpal::SampleRate(RATE));
    let _stream = match config.sample_format() {
        cpal::SampleFormat::F32 => output::<f32>(
            &device,
            &config.config(),
            queue.clone(),
            volume.clone(),
            events,
        )?,
        _ => output::<i16>(
            &device,
            &config.config(),
            queue.clone(),
            volume.clone(),
            events,
        )?,
    };
    let mut pcm = [0.; SAMPLES];
    for packet in std::iter::once(first).chain(rx) {
        if volume.load(Ordering::Relaxed) > 0 && decoder.decode(&packet, &mut pcm).is_ok() {
            queue.lock().unwrap().append(&pcm);
        }
    }
    Ok(())
}

#[derive(Clone)]
pub struct Player {
    volume: Arc<AtomicU8>,
    packets: SyncSender<Vec<u8>>,
}
impl Player {
    pub fn new(events: Sender<Vec<u8>>) -> Result<Self> {
        let (packets, rx) = sync_channel(10);
        let volume = Arc::new(AtomicU8::new(100));
        let level = volume.clone();
        std::thread::Builder::new()
            .name("screen-audio".into())
            .spawn(move || {
                // A silent Mac or simulator must not open the system audio device.
                let Ok(first) = rx.recv() else { return };
                if play(rx, level, events.clone(), first).is_err() {
                    let _ = events.try_send(vec![11]);
                }
            })?;
        Ok(Self { volume, packets })
    }
    pub fn volume(&self, v: u8) {
        self.volume.store(v.min(100), Ordering::Relaxed)
    }
    pub fn receive(&self, packet: &[u8]) {
        if self.volume.load(Ordering::Relaxed) > 0
            && (17..=4096).contains(&packet.len())
            && packet[..2] == [1, 2]
        {
            let _ = self.packets.try_send(packet.to_vec());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decode_and_buffer() -> Result<()> {
        let mut enc = opus::Encoder::new(RATE, opus::Channels::Stereo, opus::Application::Audio)?;
        let mut data = vec![1, 2];
        data.extend_from_slice(&u32::MAX.to_be_bytes());
        data.extend_from_slice(&[0; 8]);
        data.extend_from_slice(&960u16.to_be_bytes());
        data.extend(enc.encode_vec(&[0; SAMPLES], 4096)?);
        let mut d = Decoder::new()?;
        let mut pcm = [0.; SAMPLES];
        d.decode(&data, &mut pcm)?;
        assert!(d.decode(&data, &mut pcm).is_err());
        data[2..6].fill(0);
        d.decode(&data, &mut pcm)?;
        assert!(d.decode(&data[..16], &mut pcm).is_err());
        let mut q = Queue::new();
        let mut out = [1f32; 4];
        q.append(&[0.5; 2 * SAMPLES]);
        q.render(&mut out, 50);
        assert_eq!(out, [0.; 4]);
        q.append(&[0.5; SAMPLES]);
        q.render(&mut out, 50);
        assert_eq!(out, [0.25; 4]);
        q.render(&mut out, 0);
        assert_eq!(out, [0.; 4]);
        assert!(q.samples.is_empty());
        Ok(())
    }
}

#[cfg(test)]
#[test]
#[ignore = "requires a scratch audio output"]
fn scratch_output() -> Result<()> {
    let device = cpal::default_host()
        .default_output_device()
        .context("missing scratch output")?;
    let config = cpal::StreamConfig {
        channels: 2,
        sample_rate: cpal::SampleRate(RATE),
        buffer_size: cpal::BufferSize::Fixed(960),
    };
    let q = Arc::new(Mutex::new(Queue::new()));
    q.lock().unwrap().append(&[0.; SAMPLES * 3]);
    let (tx, mut rx) = tokio::sync::mpsc::channel(2);
    let stream = output::<f32>(
        &device,
        &config,
        q.clone(),
        Arc::new(AtomicU8::new(100)),
        tx,
    )?;
    for _ in 0..50 {
        std::thread::sleep(std::time::Duration::from_millis(10));
        if q.lock().unwrap().samples.is_empty() {
            break;
        }
    }
    drop(stream);
    assert!(q.lock().unwrap().samples.is_empty());
    assert!(rx.try_recv().is_err());
    Ok(())
}
