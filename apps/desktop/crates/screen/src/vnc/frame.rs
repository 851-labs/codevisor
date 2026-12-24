use crate::session::{Picture, render_image};
use anyhow::{Context, Result, ensure};
use image::{ImageDecoder, RgbaImage, codecs::jpeg::JpegDecoder};
use rfb::{Rect, VncEvent};
use std::{io::Cursor, sync::Arc};

const ROWS: usize = 256;

#[derive(Default)]
pub struct Frame {
    pub pixels: RgbaImage,
    dirty: bool,
    stripes: Vec<Option<Arc<gpui::RenderImage>>>,
}

impl Frame {
    pub fn update(&mut self, event: VncEvent) -> Result<()> {
        match event {
            VncEvent::SetResolution(s) => self.resize(s.width, s.height)?,
            VncEvent::DesktopUpdate(change) => {
                if let Some(s) = change.layout {
                    self.resize(s.width, s.height)?
                }
            }
            VncEvent::RawImage(rect, data) => self.write(rect, data)?,
            VncEvent::JpegImage(rect, data) => {
                self.validate(rect)?;
                let decoder = JpegDecoder::new(Cursor::new(data))?;
                ensure!(
                    decoder.dimensions() == (rect.width.into(), rect.height.into()),
                    "Unexpected JPEG size"
                );
                let mut pixels = image::DynamicImage::from_decoder(decoder)?
                    .into_rgba8()
                    .into_raw();
                for p in pixels.as_chunks_mut::<4>().0 {
                    p.swap(0, 2);
                }
                self.write(rect, pixels)?;
            }
            VncEvent::Copy(dst, src) => {
                self.validate(dst)?;
                self.validate(src)?;
                ensure!(
                    src.width == dst.width && src.height == dst.height,
                    "Invalid copy dimensions"
                );
                let stride = self.pixels.width() as usize * 4;
                let data: &mut [u8] = self.pixels.as_mut();
                for i in 0..dst.height {
                    let row = if dst.y > src.y { dst.height - 1 - i } else { i };
                    let offset = |r: Rect| (r.y + row) as usize * stride + r.x as usize * 4;
                    data.copy_within(
                        offset(src)..offset(src) + dst.width as usize * 4,
                        offset(dst),
                    );
                }
                self.invalidate(dst);
            }
            VncEvent::Error(e) => anyhow::bail!(e),
            _ => {}
        }
        Ok(())
    }
    fn resize(&mut self, w: u16, h: u16) -> Result<()> {
        ensure!(
            (1..=8192).contains(&w)
                && (1..=8192).contains(&h)
                && u32::from(w) * u32::from(h) <= 8_294_400,
            "Unsupported desktop resolution"
        );
        let size = (w.into(), h.into());
        if self.pixels.dimensions() != size {
            self.pixels = RgbaImage::new(size.0, size.1);
            self.dirty = false;
            self.stripes = vec![None; usize::from(h).div_ceil(ROWS)];
        }
        Ok(())
    }
    fn validate(&self, r: Rect) -> Result<()> {
        ensure!(
            r.width > 0
                && r.height > 0
                && r.x as u32 + r.width as u32 <= self.pixels.width()
                && r.y as u32 + r.height as u32 <= self.pixels.height(),
            "Invalid desktop rectangle"
        );
        Ok(())
    }
    fn write(&mut self, r: Rect, mut data: Vec<u8>) -> Result<()> {
        self.validate(r)?;
        let row = r.width as usize * 4;
        ensure!(
            data.len() == row * r.height as usize,
            "Truncated desktop rectangle"
        );
        for pixel in data.as_chunks_mut::<4>().0 {
            pixel[3] = 255;
        }
        let stride = self.pixels.width() as usize * 4;
        for (y, src) in data.chunks_exact(row).enumerate() {
            let pos = (r.y as usize + y) * stride + r.x as usize * 4;
            self.pixels
                .as_flat_samples_mut()
                .samples
                .get_mut(pos..pos + row)
                .context("Invalid framebuffer")?
                .copy_from_slice(src);
        }
        self.invalidate(r);
        Ok(())
    }

    fn invalidate(&mut self, rect: Rect) {
        let start = usize::from(rect.y);
        let end = start + usize::from(rect.height);
        self.stripes[start / ROWS..end.div_ceil(ROWS)].fill(None);
        self.dirty = true;
    }

    pub fn snapshot(&mut self) -> Option<Picture> {
        if !std::mem::take(&mut self.dirty) {
            return None;
        }
        let (width, height) = self.pixels.dimensions();
        let stride = width as usize * 4;
        let stripes = self
            .pixels
            .as_raw()
            .chunks(stride * ROWS)
            .zip(&mut self.stripes)
            .map(|(bytes, cached)| {
                cached
                    .get_or_insert_with(|| {
                        let rows = (bytes.len() / stride) as u32;
                        let image = RgbaImage::from_raw(width, rows, bytes.to_vec())
                            .expect("whole framebuffer rows");
                        render_image(image)
                    })
                    .clone()
            })
            .collect();
        Some(Picture {
            width,
            height,
            stripes,
            timing: None,
            turns: 0,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn partial_updates_keep_unchanged_stripes_and_rebuild_only_the_destination_of_a_copy() {
        let mut frame = Frame::default();
        frame.resize(2, 514).unwrap();
        let r = Rect {
            x: 0,
            y: 255,
            width: 2,
            height: 2,
        };
        frame.update(VncEvent::RawImage(r, vec![5; 16])).unwrap();
        let initial = frame.snapshot().unwrap();
        assert!(frame.snapshot().is_none());
        assert_eq!(initial.stripes.len(), 3);
        assert_eq!(initial.stripes[2].size(0).height.0, 2);
        frame
            .update(VncEvent::Copy(Rect { y: 512, ..r }, r))
            .unwrap();
        let copied = frame.snapshot().unwrap();
        assert!(Arc::ptr_eq(&initial.stripes[0], &copied.stripes[0]));
        assert!(Arc::ptr_eq(&initial.stripes[1], &copied.stripes[1]));
        assert!(!Arc::ptr_eq(&initial.stripes[2], &copied.stripes[2]));
        assert_eq!(
            copied.stripes[2].as_bytes(0).unwrap(),
            [5, 5, 5, 255].repeat(4)
        );
        frame.update(VncEvent::RawImage(r, vec![9; 16])).unwrap();
        let edited = frame.snapshot().unwrap();
        assert!(!Arc::ptr_eq(&edited.stripes[0], &copied.stripes[0]));
        assert!(!Arc::ptr_eq(&edited.stripes[1], &copied.stripes[1]));
        assert!(Arc::ptr_eq(&edited.stripes[2], &copied.stripes[2]));
        frame.resize(2, 2).unwrap();
        assert!(frame.snapshot().is_none());
    }

    #[test]
    fn overlapping_scroll_preserves_original_rows_and_opaque_bgra() {
        let mut frame = Frame::default();
        frame.resize(1, 3).unwrap();
        let r = Rect {
            x: 0,
            y: 0,
            width: 1,
            height: 2,
        };
        frame
            .update(VncEvent::RawImage(r, vec![3, 2, 1, 0, 4, 5, 6, 0]))
            .unwrap();
        frame.update(VncEvent::Copy(Rect { y: 1, ..r }, r)).unwrap();
        assert_eq!(&frame.pixels.as_raw()[4..], &[3, 2, 1, 255, 4, 5, 6, 255]);
        assert!(frame.update(VncEvent::Copy(Rect { y: 2, ..r }, r)).is_err());
    }
}
