use super::{DeviceFile, picture};
use crate::preview::Kind;
use gpui::{Image, ImageFormat, RenderImage};
use image::{
    ExtendedColorType, ImageEncoder, ImageError,
    codecs::{
        jpeg::JpegEncoder,
        png::{CompressionType, FilterType, PngEncoder},
        webp::WebPEncoder,
    },
    error::LimitErrorKind::{self, DimensionError, InsufficientMemory},
};
use std::sync::Arc;

const ROTATE_90: &[u8] = b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";

fn pasted(data: Vec<u8>, format: ImageFormat) -> DeviceFile {
    DeviceFile::image(Image::from_bytes(format, data).into())
}

fn dimensions(image: &RenderImage) -> (i32, i32) {
    let size = image.size(0);
    (size.width.0, size.height.0)
}

fn expect_limit(result: anyhow::Result<Arc<RenderImage>>, kind: LimitErrorKind) {
    let error = result.unwrap_err();
    let Some(ImageError::Limits(limit)) = error.downcast_ref::<ImageError>() else {
        panic!("Expected a decoder limit, got {error}");
    };
    assert_eq!(limit.kind(), kind);
}

#[tokio::test]
async fn a_selected_screenshot_can_exceed_both_poster_limits_but_not_the_local_read_limit() {
    let mut data = Vec::new();
    let mut pixels = vec![40; 3072 * 1536];
    pixels[3072 * 768..].fill(200);
    PngEncoder::new_with_quality(
        &mut data,
        CompressionType::Uncompressed,
        FilterType::NoFilter,
    )
    .write_image(&pixels, 3072, 1536, ExtendedColorType::L8)
    .unwrap();
    assert!(data.len() > 4 * 1024 * 1024);
    expect_limit(picture::thumbnail(&data, 480), DimensionError);

    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("screen.png");
    std::fs::write(&path, data).unwrap();
    let file = DeviceFile::selected(path.clone()).unwrap();
    let preview = file.thumbnail(Kind::Image, 480).await.unwrap();
    assert_eq!(dimensions(&preview), (480, 240));
    let pixels = preview.as_bytes(0).unwrap();
    assert_eq!(pixels.len(), 480 * 240 * 4);
    let middle = 480 * 120 * 4;
    assert_eq!(
        &pixels[middle - 4..middle + 4],
        &[40, 40, 40, 255, 200, 200, 200, 255]
    );

    std::fs::OpenOptions::new()
        .write(true)
        .open(path)
        .unwrap()
        .set_len(24 * 1024 * 1024 + 1)
        .unwrap();
    assert!(file.thumbnail(Kind::Image, 480).await.is_err());
}

#[tokio::test]
async fn a_phone_jpeg_rotates_the_fitted_frame_using_exif() {
    let mut pixels = vec![30; 6000 * 25];
    for row in pixels.as_chunks_mut::<6000>().0 {
        row[3000..].fill(220);
    }
    let mut data = Vec::new();
    let mut encoder = JpegEncoder::new(&mut data);
    encoder.set_exif_metadata(ROTATE_90.to_vec()).unwrap();
    encoder
        .write_image(&pixels, 6000, 25, ExtendedColorType::L8)
        .unwrap();

    let file = pasted(data, ImageFormat::Jpeg);
    let preview = file.thumbnail(Kind::Image, 480).await.unwrap();
    assert_eq!(dimensions(&preview), (2, 480));
    let pixels = preview.as_bytes(0).unwrap();
    assert!(pixels[0] < 40);
    assert!(pixels[pixels.len() - 4] > 210);
}

#[tokio::test]
async fn staged_webp_preserves_fractional_coverage_and_ignores_fully_transparent_colors() {
    let mut row = [0, 255, 0, 0].repeat(3000);
    row[24..28].copy_from_slice(&[255, 0, 0, 255]);
    let mut data = Vec::new();
    WebPEncoder::new_lossless(&mut data)
        .write_image(&row.repeat(25), 3000, 25, ExtendedColorType::Rgba8)
        .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("staged");
    std::fs::write(&path, data).unwrap();
    let file =
        DeviceFile::staged("shot.webp".into(), move || Ok(std::fs::File::open(&path)?)).unwrap();
    let preview = file.thumbnail(Kind::Image, 480).await.unwrap();
    assert_eq!(dimensions(&preview), (480, 4));
    assert_eq!(
        &preview.as_bytes(0).unwrap()[..12],
        &[0, 0, 255, 10, 0, 0, 255, 31, 0, 0, 0, 0]
    );
}

#[tokio::test]
async fn extended_webp_keeps_orientation_and_rejects_metadata_past_the_end_of_the_file() {
    let mut data = Vec::new();
    let mut encoder = WebPEncoder::new_lossless(&mut data);
    encoder.set_exif_metadata(ROTATE_90.to_vec()).unwrap();
    encoder
        .write_image(&[32; 6], 2, 1, ExtendedColorType::Rgb8)
        .unwrap();
    let file = pasted(data.clone(), ImageFormat::Webp);
    assert_eq!(
        dimensions(&file.thumbnail(Kind::Image, 480).await.unwrap()),
        (1, 2)
    );

    data.extend(b"XMP \xff\xff\xff\xff");
    let length = data.len() as u32 - 8;
    data[4..8].copy_from_slice(&length.to_le_bytes());
    let file = pasted(data, ImageFormat::Webp);
    assert!(file.thumbnail(Kind::Image, 480).await.is_err());
}

#[tokio::test]
async fn small_stills_are_never_enlarged_and_keep_straight_bgra() {
    let mut data = Vec::new();
    PngEncoder::new(&mut data)
        .write_image(
            &[10, 20, 30, 128, 40, 50, 60, 255],
            2,
            1,
            ExtendedColorType::Rgba8,
        )
        .unwrap();
    let file = pasted(data, ImageFormat::Png);
    let image = file.thumbnail(Kind::Image, 480).await.unwrap();
    assert_eq!(dimensions(&image), (2, 1));
    assert_eq!(
        image.as_bytes(0).unwrap(),
        &[30, 20, 10, 128, 60, 50, 40, 255]
    );
    for edge in [0, 2049] {
        assert!(file.thumbnail(Kind::Image, edge).await.is_err());
    }
}

#[tokio::test]
async fn a_single_pixel_thumbnail_can_average_more_than_65536_white_16_bit_samples() {
    let mut data = Vec::new();
    PngEncoder::new(&mut data)
        .write_image(&vec![255; 257 * 257 * 2], 257, 257, ExtendedColorType::L16)
        .unwrap();
    let file = pasted(data, ImageFormat::Png);
    let image = file.thumbnail(Kind::Image, 1).await.unwrap();
    assert_eq!(image.as_bytes(0).unwrap(), &[255; 4]);
}

#[tokio::test]
async fn oversized_png_headers_hit_independent_side_pixel_and_native_byte_limits() {
    for (width, height, depth, color, reason) in [
        (8193_u32, 1_u32, 8, 0, DimensionError),
        (1, 100_000, 8, 0, DimensionError),
        (8192, 4097, 8, 0, InsufficientMemory),
        (4096, 4097, 16, 6, InsufficientMemory),
    ] {
        let mut data = gray_png(1);
        let mut header = width.to_be_bytes().to_vec();
        header.extend(height.to_be_bytes());
        header.extend([depth, color, 0, 0, 0]);
        data[8..33].copy_from_slice(&png_chunk(b"IHDR", &header));
        let file = pasted(data, ImageFormat::Png);
        expect_limit(file.thumbnail(Kind::Image, 480).await, reason);
    }
}

#[tokio::test]
async fn a_progressive_jpeg_must_fit_its_coefficients_as_well_as_its_rgb_frame() {
    let mut data = Vec::new();
    JpegEncoder::new(&mut data)
        .write_image(&[120; 3], 1, 1, ExtendedColorType::Rgb8)
        .unwrap();
    let frame = data.windows(2).position(|m| m == [0xff, 0xc0]).unwrap();
    data[frame + 1] = 0xc2;
    data[frame + 5..frame + 7].copy_from_slice(&4000_u16.to_be_bytes());
    data[frame + 7..frame + 9].copy_from_slice(&6000_u16.to_be_bytes());
    let scan = data.windows(2).position(|m| m == [0xff, 0xda]).unwrap();
    data[scan + 12] = 0;
    let file = pasted(data, ImageFormat::Jpeg);
    expect_limit(file.thumbnail(Kind::Image, 480).await, InsufficientMemory);
}

#[tokio::test]
async fn animated_files_keep_the_first_frame_and_the_strict_side_limit() {
    for (format, small, large) in [
        (ImageFormat::Png, apng(2048), apng(2049)),
        (ImageFormat::Webp, animated_webp(2048), animated_webp(2049)),
    ] {
        let file = pasted(small, format);
        let preview = file.thumbnail(Kind::Image, 480).await.unwrap();
        assert_eq!(preview.frame_count(), 1);
        assert_eq!(dimensions(&preview), (480, 1));
        assert_eq!(&preview.as_bytes(0).unwrap()[..4], &[32, 32, 32, 255]);
        let large = pasted(large, format);
        expect_limit(large.thumbnail(Kind::Image, 480).await, DimensionError);
    }
}

#[tokio::test]
async fn a_disguised_portable_pixmap_keeps_the_poster_byte_limit() {
    let mut data = b"P6\n1 1\n255\n\x01\x02\x03".to_vec();
    data.resize(4 * 1024 * 1024 + 1, 0);
    assert_eq!(
        picture::thumbnail(&data, 480).unwrap().as_bytes(0).unwrap(),
        &[3, 2, 1, 255]
    );
    let file = pasted(data, ImageFormat::Png);
    assert!(file.thumbnail(Kind::Image, 480).await.is_err());
}

fn gray_png(width: u32) -> Vec<u8> {
    let mut data = Vec::new();
    PngEncoder::new(&mut data)
        .write_image(&vec![32; width as usize], width, 1, ExtendedColorType::L8)
        .unwrap();
    data
}

fn png_chunk(tag: &[u8; 4], payload: &[u8]) -> Vec<u8> {
    let mut chunk = (payload.len() as u32).to_be_bytes().to_vec();
    chunk.extend(tag);
    chunk.extend(payload);
    let mut crc = u32::MAX;
    for &byte in &chunk[4..] {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = (crc >> 1) ^ if crc & 1 == 0 { 0 } else { 0xedb88320 };
        }
    }
    chunk.extend((!crc).to_be_bytes());
    chunk
}

fn apng(width: u32) -> Vec<u8> {
    let mut data = gray_png(width);
    let control = png_chunk(b"acTL", &[0, 0, 0, 1, 0, 0, 0, 0]);
    let mut frame = [0; 26];
    frame[4..8].copy_from_slice(&width.to_be_bytes());
    frame[11] = 1;
    data.splice(
        33..33,
        control.into_iter().chain(png_chunk(b"fcTL", &frame)),
    );
    data
}

fn animated_webp(width: u32) -> Vec<u8> {
    let mut still = Vec::new();
    WebPEncoder::new_lossless(&mut still)
        .write_image(
            &vec![32; width as usize * 3],
            width,
            1,
            ExtendedColorType::Rgb8,
        )
        .unwrap();
    let mut data = b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\x02\0\0\0".to_vec();
    let mut size = [0; 6];
    size[..3].copy_from_slice(&(width - 1).to_le_bytes()[..3]);
    data.extend(size);
    data.extend(b"ANIM\x06\0\0\0\0\0\0\0\0\0");
    for _ in 0..2 {
        data.extend(b"ANMF");
        data.extend((still.len() as u32 + 4).to_le_bytes());
        data.extend([0; 6]);
        data.extend(size);
        data.extend([40, 0, 0, 0]);
        data.extend(&still[12..]);
    }
    let length = data.len() as u32 - 8;
    data[4..8].copy_from_slice(&length.to_le_bytes());
    data
}
