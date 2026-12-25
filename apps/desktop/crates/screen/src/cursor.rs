use crate::{
    display::Rect,
    input::Pointer,
    session::{Updates, render_image},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use gpui::{
    App, Bounds, Entity, Hitbox, MouseMoveEvent, Pixels, Point, RenderImage, Size, Window, point,
    px, size,
};
use image::{DynamicImage, ImageDecoder, codecs::png::PngDecoder};
use serde::Deserialize;
use serde_json::Value;
use std::{io::Cursor, sync::Arc};

pub const MAX_BYTES: usize = 32 * 1024;

#[derive(Default, Clone)]
pub struct RemoteCursor {
    shape: Option<Arc<Shape>>,
    position: Option<Pointer>,
}

struct Shape {
    image: Arc<RenderImage>,
    hotspot: Point<f32>,
    dimensions: Size<f32>,
    width: Option<f32>,
}

impl PartialEq for Shape {
    fn eq(&self, other: &Self) -> bool {
        self.hotspot == other.hotspot
            && self.dimensions == other.dimensions
            && self.width == other.width
            && self.image.as_bytes(0) == other.image.as_bytes(0)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Encoded {
    png: String,
    hotspot_x: u32,
    hotspot_y: u32,
    width: f32,
    height: f32,
}

impl Encoded {
    fn decode(self) -> Option<Shape> {
        let decoded = STANDARD.decode(self.png).ok()?;
        let decoder = PngDecoder::new(Cursor::new(decoded)).ok()?;
        let (w, h) = decoder.dimensions();
        if !(1..=256).contains(&w)
            || !(1..=256).contains(&h)
            || self.hotspot_x >= w
            || self.hotspot_y >= h
            || !(0. < self.width && self.width <= 1. && 0. < self.height && self.height <= 1.)
        {
            return None;
        }
        let mut pixels = DynamicImage::from_decoder(decoder).ok()?.into_rgba8();
        if !pixels.pixels().any(|p| p[3] != 0) {
            return None;
        }
        for pixel in pixels.pixels_mut() {
            pixel.0.swap(0, 2);
        }
        Some(Shape {
            image: render_image(pixels),
            hotspot: point(self.hotspot_x as f32, self.hotspot_y as f32),
            dimensions: size(w as f32, h as f32),
            width: Some(self.width),
        })
    }
}

impl Shape {
    fn vnc(rect: rfb::Rect, pixels: Vec<u8>) -> Option<Self> {
        let rfb::Rect {
            x,
            y,
            width,
            height,
        } = rect;
        if !(1..=256).contains(&width)
            || !(1..=256).contains(&height)
            || x >= width
            || y >= height
            || pixels.len() != usize::from(width) * usize::from(height) * 4
            || !pixels.as_chunks::<4>().0.iter().any(|pixel| pixel[3] != 0)
        {
            return None;
        }
        let pixels = image::RgbaImage::from_raw(width.into(), height.into(), pixels)?;
        Some(Self {
            image: render_image(pixels),
            hotspot: point(x.into(), y.into()),
            dimensions: size(width.into(), height.into()),
            width: None,
        })
    }

    fn scale(&self, screen_width: Pixels, video_width: u32) -> f32 {
        let unit = self.width.map_or(1., |width| {
            video_width as f32 * width / self.dimensions.width
        });
        let minimum = (20. / self.dimensions.height).min(unit);
        (f32::from(screen_width) * unit / video_width as f32).max(minimum)
    }

    fn frame(&self, screen: Rect, video_width: u32, position: Pointer) -> Rect {
        let scale = self.scale(screen.size.width, video_width);
        let cursor = point(
            screen.size.width * position.x,
            screen.size.height * position.y,
        );
        Bounds::new(
            screen.origin + cursor - self.hotspot.map(|n| px(n * scale)),
            self.dimensions.map(|n| px(n * scale)),
        )
    }
}

impl RemoteCursor {
    pub fn has_shape(&self) -> bool {
        self.shape.is_some()
    }

    pub fn vnc(updates: &Updates, rect: rfb::Rect, pixels: Vec<u8>) {
        let shape = Shape::vnc(rect, pixels).map(Arc::new);
        updates.send_if_modified(|s| {
            if s.cursor.shape == shape && s.cursor.position.is_none() {
                return false;
            }
            s.cursor = Self {
                shape,
                position: None,
            };
            true
        });
    }

    pub fn paint(&self, screen: Rect, video_width: u32, window: &mut Window) {
        if let Some(shape) = &self.shape
            && let Some(position) = self.position
        {
            let frame = shape.frame(screen, video_width, position);
            let _ = window.paint_image(
                screen,
                frame,
                Default::default(),
                shape.image.clone(),
                0,
                false,
            );
        }
    }

    pub fn replaced(&self, next: &Self) -> Option<Arc<RenderImage>> {
        let old = self.shape.as_ref()?;
        if next
            .shape
            .as_ref()
            .is_some_and(|shape| Arc::ptr_eq(old, shape))
        {
            return None;
        }
        Some(old.image.clone())
    }

    pub fn receive(updates: &Updates, msg: &Value) {
        if let Some(data) = msg.get("shape") {
            if let Ok(encoded) = serde_json::from_value::<Encoded>(data["_0"].clone()) {
                let shape = encoded.decode().map(Arc::new);
                updates.send_if_modified(|s| {
                    if s.cursor.shape == shape {
                        return false;
                    }
                    s.cursor.shape = shape;
                    true
                });
            }
        } else if let Some(data) = msg.get("position") {
            let position = serde_json::from_value::<Pointer>(data["_0"].clone())
                .ok()
                .filter(|p| (0.0..=1.).contains(&p.x) && (0.0..=1.).contains(&p.y));
            updates.send_if_modified(|s| {
                let changed = s.cursor.position != position;
                s.cursor.position = position;
                changed
            });
        }
    }

    pub fn datagram(updates: &Updates, payload: &[u8]) {
        if payload.len() <= MAX_BYTES
            && let Ok(value) = serde_json::from_slice::<Value>(payload)
            && value["version"] == 1
            && value["message"].get("position").is_some()
        {
            Self::receive(updates, &value["message"]);
        }
    }
}

impl crate::ScreenPane {
    pub(crate) fn track_cursor(
        pane: Entity<Self>,
        area: Hitbox,
        window: &mut Window,
        cx: &mut App,
    ) {
        let apply = move |window: &mut Window, cx: &mut App| {
            pane.update(cx, |pane, cx| {
                if pane.capture.granted
                    && pane.accepts_text(window)
                    && area.is_hovered(window)
                    && area.bounds.contains(&window.mouse_position())
                    && let Some(shape) = &pane.view.cursor.shape
                    && let Some(picture) = &pane.view.picture
                {
                    let scale = shape.scale(area.bounds.size.width, picture.width);
                    pane.local_cursor
                        .show(&shape.image, shape.hotspot, scale, window, cx);
                } else {
                    pane.local_cursor.clear();
                }
            });
        };
        window.defer(cx, apply.clone());
        window.on_mouse_event(move |_: &MouseMoveEvent, phase, window, cx| {
            if phase.capture() {
                apply(window, cx);
            }
        });
    }
}

#[cfg(test)]
mod tests;
