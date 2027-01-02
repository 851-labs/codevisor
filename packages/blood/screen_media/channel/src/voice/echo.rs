//! Takes out of the microphone what the speakers play, for devices whose system has no echo canceller of its own.
//! Each frame that is played has to come here, also a silent one, or the two drift apart.
use super::playout::{FRAME, RATE};
use anyhow::{Result, anyhow};
use sonora::config::{EchoCanceller, HighPassFilter};
use sonora::{AudioProcessing, Config, StreamConfig};

/// The canceller works on 10 ms.
const STEP: usize = RATE as usize / 100;

pub(super) struct Echo {
    canceller: AudioProcessing,
}

impl Echo {
    pub fn new() -> Self {
        let stream = StreamConfig::new(RATE, 1);
        let canceller = AudioProcessing::builder()
            .config(Config {
                echo_canceller: Some(EchoCanceller::default()),
                high_pass_filter: Some(HighPassFilter::default()),
                ..Default::default()
            })
            .capture_config(stream)
            .render_config(stream)
            .build();
        Self { canceller }
    }

    pub fn played(&mut self, pcm: &[i16; FRAME]) -> Result<()> {
        let mut unused = [0; STEP];
        for step in pcm.chunks_exact(STEP) {
            self.canceller
                .process_render_i16(step, &mut unused)
                .map_err(|e| anyhow!("echo canceller: {e:?}"))?;
        }
        Ok(())
    }

    pub fn heard(&mut self, pcm: &mut [i16; FRAME]) -> Result<()> {
        for step in pcm.chunks_exact_mut(STEP) {
            let heard: [i16; STEP] = std::array::from_fn(|i| step[i]);
            self.canceller
                .process_capture_i16(&heard, step)
                .map_err(|e| anyhow!("echo canceller: {e:?}"))?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Tones up to 4 kHz with some hiss that come and go as syllables do. Sounds above a voice would be held back.
    fn voice(pitch: f32, frames: usize) -> Vec<i16> {
        let mut state = pitch as u32;
        (0..frames * FRAME)
            .map(|i| {
                let t = i as f32 / RATE as f32;
                let syllable = (t * pitch / 9.0).sin().max(0.0);
                let glide = pitch * (t + 0.02 * (t * 5.0).sin());
                let tones = (1..(4_000.0 / pitch) as i32)
                    .map(|h| (glide * h as f32 * std::f32::consts::TAU).sin() / h as f32);
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let hiss = (state >> 16) as f32 / 65_536.0 - 0.5;
                (5_000.0 * syllable * (tones.sum::<f32>() + 0.4 * hiss)) as i16
            })
            .collect()
    }

    fn loudness(pcm: &[i16]) -> f64 {
        let sum: f64 = pcm.iter().map(|&s| f64::from(s).powi(2)).sum();
        10.0 * (sum / pcm.len() as f64 + 1e-3).log10()
    }

    #[test]
    fn the_speakers_are_taken_out_and_the_person_stays() -> Result<()> {
        const DELAY: usize = 60 * RATE as usize / 1000;
        let (call, silence) = (voice(110.0, 200), vec![0; 100 * FRAME]);
        let played = [call, silence].concat();
        let person = voice(190.0, 300);
        let mut echo = Echo::new();
        let (mut before, mut after) = (vec![], vec![]);
        for (k, frame) in played.chunks_exact(FRAME).enumerate() {
            echo.played(frame.try_into()?)?;
            let mut mic: [i16; FRAME] = std::array::from_fn(|i| {
                let at = k * FRAME + i;
                let back = at.checked_sub(DELAY).map_or(0, |at| played[at] / 2);
                // Nobody speaks here until the call is silent.
                if k < 210 { back } else { person[at] }
            });
            before.extend(mic);
            echo.heard(&mut mic)?;
            after.extend(mic);
        }
        let changed = |from: usize, to: usize| {
            loudness(&after[from * FRAME..to * FRAME]) - loudness(&before[from * FRAME..to * FRAME])
        };
        assert!(changed(100, 200) < -25.0, "echo: {} dB", changed(100, 200));
        assert!(
            changed(230, 300).abs() < 3.0,
            "voice: {} dB",
            changed(230, 300)
        );
        Ok(())
    }
}
