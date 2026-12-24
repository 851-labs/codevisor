use base64::{Engine, engine::general_purpose::STANDARD};
use gpui::RenderImage;
use image::{Frame, ImageFormat, ImageReader, Limits};
use std::{io::Cursor, sync::Arc};
use tokio::task::JoinSet;

type Decoded = (u64, Arc<RenderImage>);

#[derive(Default)]
pub(super) struct Decoder {
    running: JoinSet<Option<Decoded>>,
    pending: Option<(u64, String)>,
}

impl Decoder {
    pub fn busy(&self) -> bool {
        !self.running.is_empty()
    }

    pub fn submit(&mut self, epoch: u64, data: String) {
        if self.busy() {
            self.pending = Some((epoch, data));
            return;
        }
        self.running
            .spawn_blocking(move || Some((epoch, decode(&data)?)));
    }

    pub async fn next(&mut self) -> Option<Decoded> {
        let result = self.running.join_next().await;
        if let Some((epoch, data)) = self.pending.take() {
            self.submit(epoch, data);
        }
        result?.ok()?
    }
}

fn decode(data: &str) -> Option<Arc<RenderImage>> {
    let jpeg = STANDARD.decode(data).ok()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(1920);
    limits.max_image_height = Some(1920);
    limits.max_alloc = Some(32 * 1024 * 1024);
    let mut reader = ImageReader::with_format(Cursor::new(jpeg), ImageFormat::Jpeg);
    reader.limits(limits);
    let mut pixels = reader.decode().ok()?.into_rgba8();
    for pixel in pixels.as_chunks_mut::<4>().0 {
        pixel.swap(0, 2);
    }
    Some(Arc::new(RenderImage::new([Frame::new(pixels)])))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encoded(width: u32, format: ImageFormat) -> String {
        let pixels = image::RgbImage::from_pixel(width, 12, image::Rgb([240, 10, 12]));
        let mut bytes = Cursor::new(Vec::new());
        pixels.write_to(&mut bytes, format).unwrap();
        STANDARD.encode(bytes.into_inner())
    }

    #[tokio::test]
    async fn one_frame_decodes_at_a_time_and_only_the_latest_waits() {
        let mut decoder = Decoder::default();
        decoder.submit(3, encoded(16, ImageFormat::Jpeg));
        decoder.submit(4, encoded(20, ImageFormat::Jpeg));
        decoder.submit(5, encoded(24, ImageFormat::Jpeg));
        let (epoch, first) = decoder.next().await.unwrap();
        assert_eq!(epoch, 3);
        let bgra = first.as_bytes(0).unwrap();
        assert!(bgra[0] < 20 && bgra[2] > 230 && bgra[3] == 255);
        let (epoch, latest) = decoder.next().await.unwrap();
        assert_eq!(epoch, 5);
        assert_eq!(latest.size(0).width.0, 24);
        assert!(!decoder.busy());
    }

    #[test]
    fn only_bounded_jpeg_frames_are_rendered() {
        for data in [
            "invalid".into(),
            encoded(10, ImageFormat::Png),
            encoded(1921, ImageFormat::Jpeg),
        ] {
            assert!(decode(&data).is_none());
        }
    }
}
