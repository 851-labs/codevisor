use anyhow::{Result, ensure};

pub(super) const MAX_SECONDS: u32 = 5;
pub(super) const INVALID: &str = "Choose a readable, uncompressed PCM WAV file.";
pub(super) const EMPTY: &str = "This audio file is empty. Choose another sound.";
pub(super) const TOO_LONG: &str = "Choose a sound that’s five seconds or shorter.";

pub(super) fn validate(bytes: &[u8]) -> Result<()> {
    ensure!(!bytes.is_empty(), EMPTY);
    ensure!(
        bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WAVE",
        INVALID
    );
    ensure!(u32_le(bytes, 4) as usize == bytes.len() - 8, INVALID);
    let mut chunks = &bytes[12..];
    let mut format = None;
    let mut data_size = None;
    while !chunks.is_empty() {
        ensure!(chunks.len() >= 8, INVALID);
        let size = u32_le(chunks, 4) as usize;
        let payload = &chunks[8..];
        ensure!(size <= payload.len(), INVALID);
        match &chunks[..4] {
            b"fmt " => {
                ensure!(format.is_none(), INVALID);
                format = Some(Format::read(&payload[..size])?);
            }
            b"data" => {
                ensure!(format.is_some() && data_size.is_none(), INVALID);
                data_size = Some(size);
            }
            _ => {}
        }
        let padded = size + size % 2;
        ensure!(padded <= payload.len(), INVALID);
        chunks = &payload[padded..];
    }
    let (Some(format), Some(size)) = (format, data_size) else {
        anyhow::bail!(INVALID);
    };
    format.validate_size(size)
}

struct Format {
    sample_rate: u32,
    frame_bytes: u16,
}

impl Format {
    fn read(chunk: &[u8]) -> Result<Self> {
        ensure!(chunk.len() >= 16, INVALID);
        let channels = u16_le(chunk, 2);
        let sample_rate = u32_le(chunk, 4);
        let byte_rate = u32_le(chunk, 8);
        let frame_bytes = u16_le(chunk, 12);
        let bits = u16_le(chunk, 14);
        ensure!(pcm(chunk, bits), INVALID);
        ensure!(
            matches!(channels, 1 | 2) && matches!(bits, 8 | 16 | 24 | 32),
            INVALID
        );
        ensure!((1..=384_000).contains(&sample_rate), INVALID);
        ensure!(frame_bytes == channels * (bits / 8), INVALID);
        ensure!(byte_rate == sample_rate * u32::from(frame_bytes), INVALID);
        Ok(Self {
            sample_rate,
            frame_bytes,
        })
    }

    fn validate_size(&self, bytes: usize) -> Result<()> {
        ensure!(bytes > 0, EMPTY);
        let frame = usize::from(self.frame_bytes);
        ensure!(bytes.is_multiple_of(frame), INVALID);
        ensure!(
            bytes / frame <= (self.sample_rate * MAX_SECONDS) as usize,
            TOO_LONG
        );
        Ok(())
    }
}

fn pcm(chunk: &[u8], bits: u16) -> bool {
    const PCM_GUID: [u8; 16] = [1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113];
    match u16_le(chunk, 0) {
        1 => chunk.len() == 16 || chunk.len() == 18 && u16_le(chunk, 16) == 0,
        0xfffe => {
            chunk.len() == 40
                && u16_le(chunk, 16) == 22
                && (1..=bits).contains(&u16_le(chunk, 18))
                && chunk[24..] == PCM_GUID
        }
        _ => false,
    }
}

fn u16_le(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes(bytes[offset..offset + 2].try_into().unwrap())
}

fn u32_le(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_five_seconds_of_stereo_pcm_and_rejects_a_partial_or_extra_frame() {
        let format = Format {
            sample_rate: 44_100,
            frame_bytes: 4,
        };
        format.validate_size(882_000).unwrap();
        assert_eq!(
            format.validate_size(881_999).unwrap_err().to_string(),
            INVALID
        );
        assert_eq!(
            format.validate_size(882_004).unwrap_err().to_string(),
            TOO_LONG
        );
    }
}
