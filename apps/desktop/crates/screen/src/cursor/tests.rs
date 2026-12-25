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

fn rect() -> rfb::Rect {
    rfb::Rect {
        x: 1,
        y: 1,
        width: 2,
        height: 2,
    }
}

#[test]
fn repeated_pointer_frames_do_not_replace_the_installed_cursor() {
    let (updates, mut rx) = tokio::sync::watch::channel(Snapshot::default());
    let pixels = [30, 60, 90, 255].repeat(4);
    RemoteCursor::vnc(&updates, rect(), pixels.clone());
    let first = rx.borrow_and_update().cursor.clone();
    RemoteCursor::vnc(&updates, rect(), pixels.clone());
    assert!(!rx.has_changed().unwrap());
    assert!(first.replaced(&rx.borrow().cursor).is_none());
    RemoteCursor::vnc(&updates, rfb::Rect { x: 0, ..rect() }, pixels.clone());
    let moved = rx.borrow_and_update().cursor.clone();
    assert!(first.replaced(&moved).is_some());
    RemoteCursor::vnc(&updates, rfb::Rect { x: 0, ..rect() }, vec![255; 16]);
    assert!(moved.replaced(&rx.borrow().cursor).is_some());
    RemoteCursor::vnc(&updates, rect(), Vec::new());
    assert!(!rx.borrow_and_update().cursor.has_shape());
    RemoteCursor::vnc(&updates, rect(), Vec::new());
    assert!(!rx.has_changed().unwrap());
}

#[test]
fn vnc_consumes_bgra_shapes_and_preserves_the_hotspot_when_scaling() {
    let pixels = [100, 50, 25, 255].repeat(4);
    let shape = Shape::vnc(rect(), pixels.clone()).unwrap();
    assert_eq!(shape.image.as_bytes(0), Some(pixels.as_slice()));
    assert_eq!(shape.hotspot, point(1., 1.));
    assert_eq!(shape.scale(px(600.), 1200), 1.);
    assert_eq!(shape.scale(px(1200.), 600), 2.);
    let large = rfb::Rect {
        x: 0,
        y: 3,
        width: 40,
        height: 40,
    };
    let shape = Shape::vnc(large, [0, 0, 0, 255].repeat(1600)).unwrap();
    assert_eq!(shape.scale(px(600.), 1200), 0.5);
    assert_eq!(shape.scale(px(100.), 1200), 0.5);
}

#[test]
fn invalid_or_invisible_remote_cursors_leave_the_local_cursor_visible() {
    for bad in [
        rfb::Rect { x: 2, ..rect() },
        rfb::Rect { y: 2, ..rect() },
        rfb::Rect { width: 0, ..rect() },
        rfb::Rect {
            height: 257,
            ..rect()
        },
    ] {
        let len = usize::from(bad.width) * usize::from(bad.height) * 4;
        assert!(Shape::vnc(bad, vec![255; len]).is_none());
    }
    for data in [vec![], vec![255; 15], vec![255; 17], vec![0; 16]] {
        assert!(Shape::vnc(rect(), data).is_none());
    }
}
