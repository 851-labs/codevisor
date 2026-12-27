mod jpeg;
mod scale;
mod webp;

#[cfg(test)]
mod tests;

use super::{DeviceFile, IMAGE_LIMIT, POSTER_LIMIT, check_size, picture};
use anyhow::{Result, ensure};
use desktop_ui::raster::single_frame;
use gpui::RenderImage;
use image::{
    DynamicImage, ImageDecoder, ImageFormat, Limits,
    codecs::{jpeg::JpegDecoder, png::PngDecoder, webp::WebPDecoder},
};
use std::{io::Cursor, sync::Arc};
use tokio::sync::Semaphore;

const MAX_SIDE: u32 = 8192;
const MAX_FRAME_BYTES: u64 = 128 * 1024 * 1024;
const MAX_DECODE_BYTES: u64 = 192 * 1024 * 1024;
const PNG_READER_BYTES: u64 = 16 * 1024 * 1024;
static DECODES: Semaphore = Semaphore::const_new(1);

pub(super) async fn thumbnail(file: &DeviceFile, edge: u32) -> Result<Arc<RenderImage>> {
    let permit = DECODES.acquire().await?;
    let data = file.bytes(IMAGE_LIMIT).await?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        decode(data, edge)
    })
    .await?
}

fn decode(data: Vec<u8>, edge: u32) -> Result<Arc<RenderImage>> {
    let encoded = data.len() as u64;
    match image::guess_format(&data) {
        Ok(ImageFormat::Jpeg) => {
            if let Some(scratch) = jpeg::coefficient_bytes(&data) {
                let decoder = JpegDecoder::new(Cursor::new(data))?;
                return render(decoder, encoded + scratch, edge);
            }
        }
        Ok(ImageFormat::Png) => {
            let decoder = PngDecoder::with_limits(Cursor::new(&data), limits(PNG_READER_BYTES))?;
            if !decoder.is_apng()? {
                return render(decoder, encoded + PNG_READER_BYTES, edge);
            }
        }
        Ok(ImageFormat::WebP) => {
            let decoder = WebPDecoder::new(Cursor::new(&data))?;
            if !decoder.has_animation() {
                let scratch = webp::frame_bytes(&data, &decoder)?;
                return render(decoder, encoded + scratch, edge);
            }
        }
        _ => {}
    }
    check_size(encoded, POSTER_LIMIT)?;
    picture::thumbnail(&data, edge)
}

fn limits(bytes: u64) -> Limits {
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(bytes);
    limits
}

fn render(mut decoder: impl ImageDecoder, overhead: u64, edge: u32) -> Result<Arc<RenderImage>> {
    let (width, height) = decoder.dimensions();
    ensure!(width > 0 && height > 0, "Invalid image dimensions");
    decoder.set_limits(limits(MAX_FRAME_BYTES))?;
    let rgba_bytes = u64::from(width) * u64::from(height) * 4;
    limits(MAX_FRAME_BYTES).reserve(rgba_bytes.max(decoder.total_bytes()))?;
    let mut budget = limits(MAX_DECODE_BYTES);
    budget.reserve(overhead)?;
    budget.reserve(decoder.total_bytes())?;

    let orientation = decoder.orientation()?;
    let source = DynamicImage::from_decoder(decoder)?;
    let mut image = DynamicImage::ImageRgba8(scale::fit(source, edge));
    image.apply_orientation(orientation);
    Ok(single_frame(image.into_rgba8()))
}
