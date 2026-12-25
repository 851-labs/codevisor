use super::mesh::{Mesh, Vertex};
use anyhow::{Result, ensure};
use gpui::RenderImage;
use image::{Frame, RgbaImage};
use std::sync::Arc;

const MAX_SAMPLES: usize = 32 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Debug)]
pub(super) struct Camera {
    yaw: f32,
    pitch: f32,
    zoom: f32,
}

impl Default for Camera {
    fn default() -> Self {
        Self {
            yaw: 0.576,
            pitch: 0.308,
            zoom: 1.,
        }
    }
}

impl Camera {
    pub fn rotate(&mut self, x: f32, y: f32) {
        self.yaw = (self.yaw - x * 0.009) % std::f32::consts::TAU;
        self.pitch = (self.pitch + y * 0.009).clamp(-1.56, 1.56);
    }

    pub fn scale(&mut self, factor: f32) {
        self.zoom = (self.zoom * factor).clamp(0.3, 6.);
    }
}

#[derive(Clone, Copy)]
struct Pixel {
    x: f32,
    y: f32,
    depth: f32,
    color: [u8; 3],
}

struct FrameBuffer {
    width: usize,
    height: usize,
    pixels: Vec<[u8; 4]>,
    depths: Vec<f32>,
    remaining: usize,
}

impl Mesh {
    pub fn draw(&self, camera: Camera, height: usize) -> Result<Arc<RenderImage>> {
        let frame = self.render(camera, height)?;
        let image = RgbaImage::from_vec(
            frame.width as u32,
            frame.height as u32,
            frame.pixels.into_flattened(),
        )
        .unwrap();
        Ok(Arc::new(RenderImage::new(vec![Frame::new(image)])))
    }

    fn render(&self, camera: Camera, height: usize) -> Result<FrameBuffer> {
        ensure!((1..=1200).contains(&height), "Invalid model size");
        let width = 4 * height / 3;
        let mut frame = FrameBuffer {
            pixels: vec![[0; 4]; width * height],
            depths: vec![0.; width * height],
            width,
            height,
            remaining: MAX_SAMPLES,
        };
        let (sy, cy) = camera.yaw.sin_cos();
        let (sp, cp) = camera.pitch.sin_cos();
        let scale = height as f32 * 1.48 * camera.zoom;
        let project = |v: &Vertex| {
            let [x, y, z] = v.position;
            let horizontal = cy * x - sy * z;
            let back = sy * x + cy * z;
            let up = cp * y - sp * back;
            let depth = (3.7 - (sp * y + cp * back)).recip();
            Pixel {
                x: width as f32 * 0.5 + scale * depth * horizontal,
                y: height as f32 * 0.5 - scale * depth * up,
                depth,
                color: v.color,
            }
        };
        if self.faces.is_empty() {
            for vertex in &self.vertices {
                frame.point(project(vertex));
            }
        } else {
            let screen: Vec<_> = self.vertices.iter().map(project).collect();
            for &indices in &self.faces {
                let illumination = lighting(indices.map(|i| self.vertices[i as usize].position));
                frame.triangle(indices.map(|i| screen[i as usize]), illumination)?;
            }
        }
        Ok(frame)
    }
}

fn lighting([a, b, c]: [[f32; 3]; 3]) -> f32 {
    let [i, j, k] = std::array::from_fn(|n| b[n] - a[n]);
    let [p, q, r] = std::array::from_fn(|n| c[n] - a[n]);
    let (x, y, z) = (j * r - k * q, k * p - i * r, i * q - j * p);
    let length = (x * x + y * y + z * z).sqrt().max(1e-12);
    let primary = (-0.43 * x + 0.84 * y + 0.33 * z) / length;
    let secondary = (0.82 * x + 0.28 * y - 0.46 * z) / length;
    0.63 + primary.max(0.) * 0.49 + secondary.max(0.) * 0.28
}

impl FrameBuffer {
    fn point(&mut self, point: Pixel) {
        let x = point.x.round() as isize;
        let y = point.y.round() as isize;
        let [r, g, b] = point.color;
        for row in (y - 1).max(0)..(y + 2).min(self.height as isize) {
            for column in (x - 1).max(0)..(x + 2).min(self.width as isize) {
                let offset = row as usize * self.width + column as usize;
                if self.depths[offset] < point.depth {
                    self.pixels[offset] = [b, g, r, 255];
                    self.depths[offset] = point.depth;
                }
            }
        }
    }

    fn triangle(&mut self, [a, b, c]: [Pixel; 3], light: f32) -> Result<()> {
        let det = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
        if det.abs() < 1e-5 {
            return Ok(());
        }
        let left = a.x.min(b.x).min(c.x).floor() as usize;
        let top = a.y.min(b.y).min(c.y).floor() as usize;
        let right = (a.x.max(b.x).max(c.x).ceil() as usize).min(self.width);
        let bottom = (a.y.max(b.y).max(c.y).ceil() as usize).min(self.height);
        if left >= right || top >= bottom {
            return Ok(());
        }
        let samples = (right - left) * (bottom - top);
        ensure!(
            self.remaining >= samples,
            "This view is too complex to render."
        );
        self.remaining -= samples;
        let step_a = (b.y - c.y) / det;
        let step_b = (c.y - a.y) / det;
        let origin_a = step_a * (left as f32 + 0.5 - c.x);
        let origin_b = step_b * (left as f32 + 0.5 - c.x);
        let constant = (a.color == b.color && b.color == c.color).then(|| {
            let [r, g, b] = a.color.map(|channel| (channel as f32 * light) as u8);
            [b, g, r, 255]
        });
        for row in top..bottom {
            let dy = (row as f32 + 0.5 - c.y) / det;
            let mut wa = origin_a + (c.x - b.x) * dy;
            let mut wb = origin_b + (a.x - c.x) * dy;
            let start = row * self.width;
            for offset in start + left..start + right {
                let wc = 1. - wa - wb;
                if wa >= -1e-5 && wb >= -1e-5 && wc >= -1e-5 {
                    let depth = a.depth * wa + b.depth * wb + c.depth * wc;
                    if self.depths[offset] < depth {
                        self.depths[offset] = depth;
                        self.pixels[offset] = constant.unwrap_or_else(|| {
                            let channel = |i: usize| {
                                let color = a.color[i] as f32 * wa * a.depth
                                    + b.color[i] as f32 * wb * b.depth
                                    + c.color[i] as f32 * wc * c.depth;
                                (color * light / depth) as u8
                            };
                            [channel(2), channel(1), channel(0), 255]
                        });
                    }
                }
                wa += step_a;
                wb += step_b;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
