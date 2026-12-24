use super::{PACKET_FRAMES, RATE};
use cpal::{FromSample, Sample};
use std::collections::VecDeque;

const BASE: usize = 2 * PACKET_FRAMES;
const MAX_TARGET: usize = 8 * PACKET_FRAMES;
const SLACK: usize = 7_200;
const DRAIN: usize = 1_200;
const MAX_GAP: usize = 5;
const UNDERRUN_MARGIN: usize = RATE as usize / 100;
const STABLE_REDUCTION: usize = RATE as usize / 500;

type Frame = [f32; 2];
pub(super) type Samples = [f32; PACKET_FRAMES * 2];

pub(super) struct Buffer {
    frames: VecDeque<Frame>,
    target: usize,
    playing: bool,
    phase: u32,
    stable: usize,
}

impl Buffer {
    pub fn new() -> Self {
        Self {
            frames: VecDeque::with_capacity(MAX_TARGET + SLACK),
            target: BASE,
            playing: false,
            phase: 0,
            stable: 0,
        }
    }

    pub fn push(&mut self, missing: usize, samples: &Samples) {
        if missing > MAX_GAP {
            self.frames.clear();
            self.playing = false;
            self.phase = 0;
        }
        let silence = if missing <= MAX_GAP {
            missing * PACKET_FRAMES
        } else {
            0
        };
        let limit = self.target + SLACK - PACKET_FRAMES - silence;
        let excess = self.frames.len().saturating_sub(limit);
        self.frames.drain(..excess);
        self.frames.resize(self.frames.len() + silence, [0.; 2]);
        self.frames.extend(samples.as_chunks::<2>().0);
    }

    pub fn render<T: Sample + FromSample<f32>>(
        &mut self,
        output: &mut [T],
        channels: usize,
        rate: u32,
        gain: f32,
    ) {
        output.fill(T::EQUILIBRIUM);
        if !self.playing && self.frames.len() < self.target {
            return;
        }
        self.playing = true;
        let needed = (output.len() / channels * RATE as usize).div_ceil(rate as usize);
        let excess = self
            .frames
            .len()
            .saturating_sub(self.target + DRAIN + needed);
        self.frames.drain(..excess.min(needed / 10));

        let mut consumed = 0;
        for frame in output.chunks_exact_mut(channels) {
            let Some(&first) = self.frames.get(consumed) else {
                self.playing = false;
                self.phase = 0;
                self.stable = 0;
                self.target = (self.target + UNDERRUN_MARGIN).min(MAX_TARGET);
                break;
            };
            let [left, right] = if self.phase == 0 {
                first
            } else {
                let second = self.frames.get(consumed + 1).unwrap_or(&first);
                let mix = self.phase as f32 / rate as f32;
                std::array::from_fn(|i| first[i] + (second[i] - first[i]) * mix)
            };
            if channels == 1 {
                frame[0] = T::from_sample((left + right) * 0.5 * gain);
            } else {
                frame[0] = T::from_sample(left * gain);
                frame[1] = T::from_sample(right * gain);
            }
            self.phase += RATE;
            consumed += (self.phase / rate) as usize;
            self.phase %= rate;
        }
        self.frames.drain(..consumed.min(self.frames.len()));
        if self.playing {
            self.stable += consumed;
            if self.stable >= RATE as usize {
                self.stable = 0;
                self.target = (self.target - STABLE_REDUCTION).max(BASE);
            }
        }
    }
}
