use anyhow::{Result, ensure};
use gpui::RenderImage;
use image::{
    AnimationDecoder, DynamicImage, Frame, ImageDecoder, ImageFormat, ImageReader, Limits,
    RgbaImage,
    codecs::{gif::GifDecoder, png::PngDecoder, webp::WebPDecoder},
};
use std::{io::Cursor, sync::Arc};

const MAX_DECODED_BYTES: u64 = 192 * 1024 * 1024;
const PREVIEW: Budget = Budget {
    edge: 8192,
    bytes: MAX_DECODED_BYTES,
    frames: usize::MAX,
};

#[derive(Clone, Copy)]
pub struct Budget {
    pub edge: u32,
    pub bytes: u64,
    pub frames: usize,
}

impl Budget {
    fn limits(self) -> Limits {
        let mut limits = Limits::default();
        limits.max_image_width = Some(self.edge);
        limits.max_image_height = Some(self.edge);
        limits.max_alloc = Some(self.bytes);
        limits
    }

    pub fn png(self, bytes: &[u8], edge: u32) -> Result<Arc<RenderImage>> {
        let limits = self.limits();
        let decoder = PngDecoder::with_limits(Cursor::new(bytes), limits.clone())?;
        ensure!(!decoder.is_apng()?, "Expected a still PNG");
        still(decoder, limits, edge)
    }

    pub fn webp(self, bytes: &[u8]) -> Result<Arc<RenderImage>> {
        let limits = self.limits();
        let mut decoder = WebPDecoder::new(Cursor::new(bytes))?;
        if decoder.has_animation() {
            decoder.set_limits(limits.clone())?;
            animation(decoder, limits, self.frames)
        } else {
            still(decoder, limits, self.edge)
        }
    }
}

pub fn raster(bytes: &[u8]) -> Result<Arc<RenderImage>> {
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let limits = PREVIEW.limits();
    reader.limits(limits.clone());
    match reader.format() {
        Some(ImageFormat::Png) => {
            let decoder = PngDecoder::with_limits(reader.into_inner(), limits.clone())?;
            if decoder.is_apng()? {
                animation(decoder.apng()?, limits, PREVIEW.frames)
            } else {
                still(decoder, limits, PREVIEW.edge)
            }
        }
        Some(ImageFormat::Gif) => {
            let mut decoder = GifDecoder::new(reader.into_inner())?;
            decoder.set_limits(limits.clone())?;
            animation(decoder, limits, PREVIEW.frames)
        }
        Some(ImageFormat::WebP) => PREVIEW.webp(bytes),
        _ => still(reader.into_decoder()?, limits, PREVIEW.edge),
    }
}

pub fn thumbnail(bytes: &[u8], edge: u32) -> Result<Arc<RenderImage>> {
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let limits = Budget {
        edge: 2048,
        bytes: 16 * 1024 * 1024,
        frames: 1,
    }
    .limits();
    reader.limits(limits.clone());
    still(reader.into_decoder()?, limits, edge)
}

fn still(mut decoder: impl ImageDecoder, limits: Limits, edge: u32) -> Result<Arc<RenderImage>> {
    let budget = limits.max_alloc.unwrap_or(MAX_DECODED_BYTES);
    decoder.set_limits(limits)?;
    let (width, height) = decoder.dimensions();
    ensure!(
        decoder.total_bytes() <= budget && u64::from(width) * u64::from(height) <= budget / 4,
        "Image too large"
    );
    let orientation = decoder.orientation()?;
    let mut image = DynamicImage::from_decoder(decoder)?;
    image.apply_orientation(orientation);
    if width.max(height) > edge {
        image = image.thumbnail(edge, edge);
    }
    Ok(single_frame(image.into_rgba8()))
}

pub fn single_frame(image: RgbaImage) -> Arc<RenderImage> {
    let mut frame = Frame::new(image);
    to_bgra(&mut frame);
    Arc::new(RenderImage::new([frame]))
}

fn animation<'a>(
    decoder: impl AnimationDecoder<'a>,
    mut limits: Limits,
    max_frames: usize,
) -> Result<Arc<RenderImage>> {
    let mut frames = Vec::new();
    for frame in decoder.into_frames() {
        ensure!(frames.len() < max_frames, "Too many image frames");
        let mut frame = frame?;
        limits.reserve((frame.buffer().len() + size_of::<Frame>()) as u64)?;
        to_bgra(&mut frame);
        frames.push(frame);
    }
    ensure!(!frames.is_empty(), "Image contains no frames");
    Ok(Arc::new(RenderImage::new(frames)))
}

fn to_bgra(frame: &mut Frame) {
    for pixel in frame.buffer_mut().as_chunks_mut::<4>().0 {
        pixel.swap(0, 2);
    }
}

#[cfg(test)]
mod tests;
