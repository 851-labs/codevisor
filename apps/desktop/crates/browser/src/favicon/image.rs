use base64::{Engine, engine::general_purpose::STANDARD};
use image::{DynamicImage, ImageFormat, ImageReader, Limits};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{io::Cursor, sync::Arc};

pub(super) const MAX_DOWNLOAD: usize = 1024 * 1024;
const MAX_PNG: usize = 128 * 1024;
const MAX_STORED_SIDE: u32 = 256;
const THUMBNAIL: u32 = 64;

#[derive(Clone)]
pub(crate) struct Icon {
    pub reference: String,
    pub image: Arc<gpui::Image>,
    pub shared: bool,
}

#[derive(Deserialize)]
struct Response {
    favicon: Option<String>,
}

impl Icon {
    pub(super) fn from_thumbnail(bytes: &[u8]) -> Option<Self> {
        let png = thumbnail(bytes, ImageFormat::Png, THUMBNAIL)?;
        Some(Self::new(digest(&png), png, false))
    }

    pub(super) fn from_site(bytes: &[u8]) -> Option<Self> {
        if bytes.len() > MAX_DOWNLOAD {
            return None;
        }
        let format = image::guess_format(bytes).ok()?;
        if !matches!(
            format,
            ImageFormat::Png
                | ImageFormat::Ico
                | ImageFormat::Jpeg
                | ImageFormat::Gif
                | ImageFormat::WebP
        ) {
            return None;
        }
        let png = thumbnail(bytes, format, 1024)?;
        Some(Self::new(digest(&png), png, false))
    }

    pub(super) fn from_server(reference: &str, body: &[u8]) -> Option<Self> {
        let data = serde_json::from_slice::<Response>(body).ok()?.favicon?;
        let bytes = STANDARD.decode(data).ok()?;
        if bytes.len() > MAX_PNG || digest(&bytes) != reference {
            return None;
        }
        let png = thumbnail(&bytes, ImageFormat::Png, MAX_STORED_SIDE)?;
        Some(Self::new(reference.to_owned(), png, true))
    }

    fn new(reference: String, png: Vec<u8>, shared: bool) -> Self {
        Self {
            shared,
            reference,
            image: Arc::new(gpui::Image::from_bytes(gpui::ImageFormat::Png, png)),
        }
    }
}

fn thumbnail(bytes: &[u8], format: ImageFormat, max_side: u32) -> Option<Vec<u8>> {
    let mut limits = Limits::default();
    limits.max_image_width = Some(max_side);
    limits.max_image_height = Some(max_side);
    limits.max_alloc = Some(16 * 1024 * 1024);
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    reader.limits(limits);
    let source = reader.decode().ok()?;
    let scaled = if source.width().max(source.height()) > THUMBNAIL {
        source.thumbnail(THUMBNAIL, THUMBNAIL)
    } else {
        source
    };
    let mut data = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(scaled.into_rgba8())
        .write_to(&mut data, ImageFormat::Png)
        .ok()?;
    Some(data.into_inner())
}

fn digest(png: &[u8]) -> String {
    Sha256::digest(png)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn site(width: u32, format: ImageFormat) -> Vec<u8> {
        let mut encoded = Cursor::new(Vec::new());
        DynamicImage::new_rgba8(width, 32)
            .write_to(&mut encoded, format)
            .unwrap();
        encoded.into_inner()
    }

    #[test]
    fn site_images_are_normalized_before_hashing_and_sharing() {
        for format in [ImageFormat::Ico, ImageFormat::Png] {
            let icon = Icon::from_site(&site(128, format)).unwrap();
            let png = icon.image.bytes();
            let pixels = image::load_from_memory_with_format(png, ImageFormat::Png).unwrap();
            assert_eq!((pixels.width(), pixels.height()), (64, 16));
            assert_eq!(icon.reference, digest(png));
            assert!(png.len() <= MAX_PNG);
        }
        assert!(Icon::from_site(&site(1025, ImageFormat::Png)).is_none());
        assert!(Icon::from_site(b"<html></html>").is_none());
        assert!(Icon::from_site(&vec![0; MAX_DOWNLOAD + 1]).is_none());
    }

    #[test]
    fn restored_references_require_a_matching_bounded_png() {
        let response = |bytes: &[u8]| {
            serde_json::to_vec(&serde_json::json!({"favicon":STANDARD.encode(bytes)})).unwrap()
        };
        let png = site(256, ImageFormat::Png);
        assert!(Icon::from_server(&digest(&png), &response(&png)).is_some());
        assert!(Icon::from_server(&"0".repeat(64), &response(&png)).is_none());
        for data in [
            site(257, ImageFormat::Png),
            site(32, ImageFormat::Ico),
            png[..24].to_vec(),
        ] {
            assert!(Icon::from_server(&digest(&data), &response(&data)).is_none());
        }
    }
}
