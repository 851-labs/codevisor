use super::motion::Still;
use crate::{
    ScreenPane,
    display::{Rect, fit},
    session::{Snapshot, render_image},
};
use gpui::{Bounds, Context, RenderImage, Size, Task, Window, px, size};
use image::RgbaImage;
use std::{
    sync::Arc,
    time::{Duration, Instant},
};

#[derive(Default)]
pub(super) struct Rotation {
    pub held: Option<Still>,
    pub preview: Option<Preview>,
    task: Option<Task<()>>,
}

#[derive(Clone)]
pub(super) struct Preview {
    image: Arc<RenderImage>,
    dimensions: Size<f32>,
    from: Size<f32>,
    fraction: f32,
}

impl Preview {
    pub fn paint(&self, area: Rect, end_scale: f32, window: &mut Window) {
        let (_, start) = fit(area, self.from, 1.5);
        let scale = start + (end_scale - start) * self.fraction;
        let bounds = Bounds::centered_at(area.center(), self.dimensions.map(|v| px(v * scale)));
        let _ = window.paint_image(
            bounds,
            bounds,
            Default::default(),
            self.image.clone(),
            0,
            false,
        );
    }
}

fn quarter_turns(from: usize, to: usize) -> i32 {
    (to as i32 - from as i32 + 6) % 4 - 2
}

impl ScreenPane {
    pub(crate) fn observe_rotation(&mut self, next: &Snapshot, cx: &mut Context<Self>) {
        if !next.live() || next.device.display != self.view.device.display {
            self.sim.rotation = Rotation::default();
            return;
        }
        let old = &self.view.device;
        let turns = quarter_turns(old.held(), next.device.held());
        if turns == 0 {
            return;
        }
        self.sim.rotation = Rotation::default();
        let (Some(face), Some(picture)) = (&self.sim.face, &self.view.picture) else {
            return;
        };
        if !face.matches(picture, old.turns()) {
            return;
        }
        let envelope = self
            .sim
            .profile
            .as_ref()
            .and_then(|p| p.fold_size(old))
            .unwrap_or(face.canvas);
        let still = Still {
            face: face.clone(),
            picture: picture.clone(),
        };
        self.sim.rotation.held = Some(still.clone());
        self.sim.rotation.task = Some(cx.spawn(async move |weak, cx| {
            let start = Instant::now();
            let snapshot = cx
                .background_executor()
                .spawn(async move { SnapshotImage::capture(still, envelope) })
                .await;
            let snapshot = Arc::new(snapshot);
            loop {
                let frame = Instant::now();
                let t = frame.duration_since(start).as_secs_f32() / 0.35;
                if t >= 1. {
                    break;
                }
                let source = snapshot.clone();
                let preview = cx
                    .background_executor()
                    .spawn(async move { source.turn(turns, t) })
                    .await;
                if weak
                    .update(cx, |pane, cx| {
                        let rotation = &mut pane.sim.rotation;
                        if let Some(last) = rotation.preview.replace(preview) {
                            cx.drop_image(last.image, None);
                        }
                        rotation.held = None;
                        cx.notify();
                    })
                    .is_err()
                {
                    return;
                }
                let delay = Duration::from_millis(16).saturating_sub(frame.elapsed());
                if !delay.is_zero() {
                    cx.background_executor().timer(delay).await;
                }
            }
            let _ = weak.update(cx, |pane, cx| {
                if let Some(last) = pane.sim.rotation.preview.take() {
                    cx.drop_image(last.image, None);
                }
                pane.sim.rotation.held = None;
                cx.notify();
            });
        }));
    }
}

struct SnapshotImage {
    pixels: RgbaImage,
    scale: f32,
    envelope: Size<f32>,
}

impl SnapshotImage {
    fn capture(still: Still, envelope: Size<f32>) -> Self {
        let face = &still.face;
        let longest = 1024.;
        let scale = (longest / face.canvas.width.max(face.canvas.height)).min(1.5);
        let extent = face.canvas.map(|n| (n * scale).ceil().max(1.) as u32);
        let mut snapshot = Self {
            pixels: RgbaImage::new(extent.width, extent.height),
            scale,
            envelope,
        };
        let buttons = |dest: &mut Self, top: bool| {
            for b in face.buttons.iter().filter(|b| b.on_top == top) {
                dest.blit(b.normal, Some(&b.image), None);
            }
        };
        buttons(&mut snapshot, false);
        let rounded = face
            .frame
            .is_none()
            .then_some((face.bezel, face.outer_radius));
        snapshot.blit(face.bezel, face.frame.as_deref(), rounded);
        buttons(&mut snapshot, true);
        let clip = Some((face.screen, face.radius));
        for (stripe, bounds, _) in still.picture.tiles(face.screen.map(px), px(0.)) {
            snapshot.blit(bounds.map(f32::from), Some(stripe), clip);
        }
        if let Some(mask) = &face.cutout {
            snapshot.blit(face.screen, Some(mask), clip);
        }
        snapshot
    }

    fn blit(
        &mut self,
        area: Bounds<f32>,
        image: Option<&RenderImage>,
        clip: Option<(Bounds<f32>, f32)>,
    ) {
        let (data, w, h) = if let Some(image) = image {
            let size = image.size(0);
            (
                image.as_bytes(0).unwrap().as_chunks::<4>().0,
                size.width.0 as usize,
                size.height.0 as usize,
            )
        } else {
            (&[[20, 20, 20, 255]][..], 1, 1)
        };
        let pixel = |x: f32| (x * self.scale).round() as usize;
        let stride = self.pixels.width() as usize;
        let (left, right) = (pixel(area.left()), pixel(area.right()).min(stride));
        let (top, bottom) = (
            pixel(area.top()),
            pixel(area.bottom()).min(self.pixels.height() as usize),
        );
        if left >= right || top >= bottom {
            return;
        }
        let columns: Vec<_> = (0..right - left)
            .map(|x| (x * 2 + 1) * w / (2 * (right - left)))
            .collect();
        let dest = self.pixels.as_chunks_mut::<4>().0;
        for y in top..bottom {
            let (start, end) = if let Some((bounds, radius)) = clip {
                let row = (y as f32 + 0.5) / self.scale;
                let dy = (radius - (row - bounds.top()).min(bounds.bottom() - row)).max(0.);
                let cut = if dy > 0. {
                    radius - (radius * radius - dy * dy).max(0.).sqrt()
                } else {
                    0.
                };
                (
                    left.max(pixel(bounds.left() + cut)),
                    right.min(pixel(bounds.right() - cut)),
                )
            } else {
                (left, right)
            };
            if start >= end {
                continue;
            }
            let offset = ((y - top) * 2 + 1) * h / (2 * (bottom - top)) * w;
            let output = &mut dest[y * stride + start..y * stride + end];
            for (dst, &column) in output.iter_mut().zip(&columns[start - left..]) {
                composite(dst, data[offset + column]);
            }
        }
    }

    fn turn(&self, turns: i32, t: f32) -> Preview {
        let fraction = t * t * (3. - 2. * t);
        let angle = turns as f32 * std::f32::consts::FRAC_PI_2 * fraction;
        let (w, h) = self.pixels.dimensions();
        let (sin, cos) = angle.sin_cos();
        let width = (cos.abs() * w as f32 + sin.abs() * h as f32).ceil() as u32;
        let height = (sin.abs() * w as f32 + cos.abs() * h as f32).ceil() as u32;
        let mut output = RgbaImage::new(width, height);
        let input = self.pixels.as_chunks::<4>().0;
        let fixed = |v: f32| (v * 65536.).round() as i32;
        let (dx, dy) = (fixed(cos), fixed(-sin));
        let x = (1. - width as f32) / 2.;
        for (y, row) in output
            .as_chunks_mut::<4>()
            .0
            .chunks_exact_mut(width as usize)
            .enumerate()
        {
            let y = y as f32 + (1. - height as f32) / 2.;
            let mut u = fixed(w as f32 / 2. + x * cos + y * sin);
            let mut v = fixed(h as f32 / 2. - x * sin + y * cos);
            for out in row {
                let col = (u >> 16) as u32;
                let line = (v >> 16) as u32;
                if col < w && line < h {
                    *out = input[(line * w + col) as usize];
                }
                u += dx;
                v += dy;
            }
        }
        Preview {
            image: render_image(output),
            from: self.envelope,
            fraction,
            dimensions: size(width as f32 / self.scale, height as f32 / self.scale),
        }
    }
}

fn composite(dst: &mut [u8; 4], src: [u8; 4]) {
    if src[3] == 0 {
        return;
    }
    if src[3] == 255 || dst[3] == 0 {
        *dst = src;
        return;
    }
    let a = u32::from(src[3]) * 255;
    let b = u32::from(dst[3]) * (255 - u32::from(src[3]));
    for i in 0..3 {
        dst[i] = ((u32::from(src[i]) * a + u32::from(dst[i]) * b) / (a + b)) as u8;
    }
    dst[3] = ((a + b) / 255) as u8;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{session::Picture, simulator::Face};

    #[test]
    fn shortest_turns_cross_portrait_without_spinning_all_the_way_around() {
        assert_eq!(quarter_turns(3, 0), 1);
        assert_eq!(quarter_turns(0, 3), -1);
        assert_eq!(quarter_turns(0, 2), -2);
        assert_eq!(quarter_turns(2, 2), 0);
    }

    #[test]
    fn quarter_turn_composes_color_video_and_transparent_device_corners() {
        let face = Arc::new(Face::bare(size(40., 60.), 6.));
        let picture = Arc::new(Picture::single(image::RgbaImage::from_pixel(
            40,
            60,
            image::Rgba([80, 40, 200, 255]),
        )));
        let image = SnapshotImage::capture(Still { face, picture }, size(52., 72.));
        let preview = image.turn(1, 1.);
        assert!((preview.dimensions.width - 72.).abs() < 1.);
        assert!((preview.dimensions.height - 52.).abs() < 1.);
        let size = preview.image.size(0);
        let data = preview.image.as_bytes(0).unwrap();
        let center = (size.height.0 / 2 * size.width.0 + size.width.0 / 2) as usize * 4;
        assert_eq!(data[3], 0);
        assert_eq!(&data[center..center + 4], &[80, 40, 200, 255]);
    }
}
