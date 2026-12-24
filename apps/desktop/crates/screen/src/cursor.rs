use crate::{
    display::Rect,
    input::Pointer,
    session::{Updates, render_image},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use gpui::{Bounds, Point, RenderImage, Size, Window, point, px, size};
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
    width: f32,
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
            width: self.width,
        })
    }
}

impl Shape {
    fn frame(&self, screen: Rect, video_width: u32, position: Pointer) -> Rect {
        let unit = video_width as f32 * self.width / self.dimensions.width;
        let minimum = (20. / self.dimensions.height).min(unit);
        let scale =
            (f32::from(screen.size.width) * self.width / self.dimensions.width).max(minimum);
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
                updates.send_modify(|s| s.cursor.shape = shape);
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::Snapshot;
    use image::{ImageFormat, Rgba, RgbaImage};
    use serde_json::json;

    fn encoded(width: u32, alpha: u8) -> Encoded {
        let mut bytes = Cursor::new(Vec::new());
        RgbaImage::from_pixel(width, 16, Rgba([25, 50, 90, alpha]))
            .write_to(&mut bytes, ImageFormat::Png)
            .unwrap();
        Encoded {
            png: STANDARD.encode(bytes.into_inner()),
            hotspot_x: 1,
            hotspot_y: 2,
            width: 0.05,
            height: 0.16,
        }
    }

    #[test]
    fn subscribed_cursor_obeys_hotspot_and_minimum_readable_size() {
        let shape = encoded(10, 128).decode().unwrap();
        assert_eq!(&shape.image.as_bytes(0).unwrap()[..4], &[90, 50, 25, 128]);
        let screen = Rect::new(point(px(0.), px(100.)), size(px(400.), px(200.)));
        let frame = shape.frame(screen, 200, Pointer { x: 0.25, y: 0.25 });
        assert_eq!(
            frame,
            Rect::new(point(px(98.), px(146.)), size(px(20.), px(32.)))
        );
        let frame = shape.frame(
            Rect::new(Point::default(), size(px(150.), px(75.))),
            400,
            Pointer { x: 0., y: 0. },
        );
        assert_eq!(frame.size.height, px(20.));
    }

    #[test]
    fn validates_image_dimensions_hotspots_and_position_datagrams() {
        assert!(encoded(257, 255).decode().is_none());
        assert!(encoded(1, 255).decode().is_none());
        assert!(encoded(2, 0).decode().is_none());
        let (updates, rx) = tokio::sync::watch::channel(Snapshot::default());
        let position = br#"{"version":1,"message":{"position":{"_0":{"x":0.2,"y":0.5}}}}"#;
        RemoteCursor::datagram(&updates, position);
        assert_eq!(
            rx.borrow().cursor.position,
            Some(Pointer { x: 0.2, y: 0.5 })
        );
        RemoteCursor::receive(&updates, &json!({"position":{}}));
        assert!(rx.borrow().cursor.position.is_none());
        RemoteCursor::datagram(
            &updates,
            br#"{"version":2,"message":{"position":{"_0":{"x":0.5,"y":0.5}}}}"#,
        );
        assert!(rx.borrow().cursor.position.is_none());
    }
}
