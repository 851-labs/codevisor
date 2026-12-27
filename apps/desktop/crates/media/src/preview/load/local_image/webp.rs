use anyhow::{Context as _, Result, ensure};
use image::ImageDecoder;

const INVALID: &str = "Invalid WebP image";
const YUV_BLOCK_BYTES: u64 = 16 * 16 + 2 * 8 * 8;

pub(super) fn frame_bytes(data: &[u8], decoder: &impl ImageDecoder) -> Result<u64> {
    let (header, mut chunks) = data.split_first_chunk::<12>().context(INVALID)?;
    let length = u32::from_le_bytes(header[4..8].try_into()?) as usize;
    ensure!(length == data.len() - 8, INVALID);

    let (width, height) = decoder.dimensions();
    let pixels = u64::from(width) * u64::from(height);
    let transform_maps = u64::from(width.div_ceil(4)) * u64::from(height.div_ceil(4)) * 16;
    let mut scratch = 0;
    while !chunks.is_empty() {
        let (header, rest) = chunks.split_first_chunk::<8>().context(INVALID)?;
        let length = u32::from_le_bytes(header[4..].try_into()?) as usize;
        let (chunk, rest) = rest.split_at_checked(length).context(INVALID)?;
        chunks = rest.get(length % 2..).context(INVALID)?;
        match &header[..4] {
            b"VP8 " => {
                let header = chunk.first_chunk::<10>().context(INVALID)?;
                let w = u16::from_le_bytes([header[6], header[7]]) & 0x3fff;
                let h = u16::from_le_bytes([header[8], header[9]]) & 0x3fff;
                ensure!((u32::from(w), u32::from(h)) == (width, height), INVALID);
                let blocks = u64::from(width.div_ceil(16)) * u64::from(height.div_ceil(16));
                scratch += blocks * YUV_BLOCK_BYTES;
            }
            b"VP8L" => {
                scratch += transform_maps;
                if !decoder.color_type().has_alpha() {
                    scratch += 4 * pixels;
                }
            }
            b"ALPH" => scratch += 5 * pixels + transform_maps,
            b"ANIM" | b"ANMF" => anyhow::bail!(INVALID),
            _ => {}
        }
    }
    Ok(scratch)
}
