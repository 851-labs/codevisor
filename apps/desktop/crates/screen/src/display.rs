use crate::{
    input::Pointer,
    session::Picture,
    simulator::{DeviceCanvas, Scene},
};
use gpui::{Bounds, Corners, Pixels, Point, Size, Window, px, size};

pub type Rect = Bounds<Pixels>;

pub fn fit(area: Rect, dimensions: Size<f32>, limit: f32) -> (Rect, f32) {
    let scale = (f32::from(area.size.width) / dimensions.width)
        .min(f32::from(area.size.height) / dimensions.height)
        .min(limit)
        .max(0.);
    (
        Bounds::centered_at(area.center(), dimensions.map(|v| px(v * scale))),
        scale,
    )
}

impl Picture {
    pub fn presented(&self) -> Size<f32> {
        let (w, h) = (self.width as f32, self.height as f32);
        if self.turns % 2 == 1 {
            size(h, w)
        } else {
            size(w, h)
        }
    }

    pub fn paint(&self, area: Rect, radius: Pixels, window: &mut Window) {
        for (image, stripe, corners) in self.tiles(area, radius) {
            let _ = window.paint_image(stripe, stripe, corners, image.clone(), 0, false);
        }
    }

    pub(crate) fn tiles(
        &self,
        area: Rect,
        radius: Pixels,
    ) -> impl Iterator<Item = (&std::sync::Arc<gpui::RenderImage>, Rect, Corners<Pixels>)> {
        let mut offset = 0;
        self.stripes.iter().map(move |image| {
            let pixels = image.size(0);
            let length = if self.turns % 2 == 1 {
                pixels.width
            } else {
                pixels.height
            }
            .0 as u32;
            let (stripe, corners) = self.stripe(area, radius, offset, length);
            offset += length;
            (image, stripe, corners)
        })
    }

    fn stripe(
        &self,
        area: Rect,
        radius: Pixels,
        offset: u32,
        length: u32,
    ) -> (Rect, Corners<Pixels>) {
        let start = if matches!(self.turns, 1 | 2) {
            self.height - offset - length
        } else {
            offset
        };
        let leading = if start == 0 { radius } else { px(0.) };
        let trailing = if start + length == self.height {
            radius
        } else {
            px(0.)
        };
        let position = start as f32 / self.height as f32;
        let fraction = length as f32 / self.height as f32;
        let mut stripe = area;
        let corners = if self.turns % 2 == 1 {
            stripe.origin.x += area.size.width * position;
            stripe.size.width = area.size.width * fraction;
            Corners {
                top_left: leading,
                bottom_left: leading,
                top_right: trailing,
                bottom_right: trailing,
            }
        } else {
            stripe.origin.y += area.size.height * position;
            stripe.size.height = area.size.height * fraction;
            Corners {
                top_left: leading,
                top_right: leading,
                bottom_left: trailing,
                bottom_right: trailing,
            }
        };
        (stripe, corners)
    }
}

#[derive(Default)]
pub struct Viewport {
    pub screen: Rect,
    pub device: Option<Scene>,
}

impl Viewport {
    pub fn new(area: Rect, device: Option<DeviceCanvas>, picture: Option<&Picture>) -> Self {
        if let Some(device) = device {
            let scene = device.place(area);
            Self {
                screen: scene.live_screen(picture).unwrap_or_default(),
                device: Some(scene),
            }
        } else {
            let screen = picture
                .map(|p| fit(area, p.presented(), f32::INFINITY).0)
                .unwrap_or_default();
            Self {
                screen,
                device: None,
            }
        }
    }

    pub fn paint(&self, picture: Option<&Picture>, window: &mut Window) {
        if let Some(device) = &self.device {
            device.paint(picture, window);
        } else if let Some(picture) = picture {
            picture.paint(self.screen, px(0.), window);
        }
    }

    pub fn position(&self, position: Point<Pixels>) -> Point<Pixels> {
        self.device
            .as_ref()
            .map_or(position, |scene| scene.flatten(position))
    }

    pub fn button(&self, position: Point<Pixels>) -> Option<&str> {
        self.device.as_ref()?.button(self.position(position))
    }

    pub fn normalized(&self, position: Point<Pixels>, clamp: bool) -> Option<Pointer> {
        let rect = self.screen;
        if rect.size.width <= px(0.)
            || rect.size.height <= px(0.)
            || (!clamp && !rect.contains(&position))
        {
            return None;
        }
        let bounded = position.clamp(&rect.origin, &rect.bottom_right());
        let p = self.position(bounded) - rect.origin;
        Some(Pointer {
            x: (p.x / rect.size.width).clamp(0., 1.),
            y: (p.y / rect.size.height).clamp(0., 1.),
        })
    }

    pub fn edge(&self, position: Point<Pixels>) -> Option<&'static str> {
        let p = position - self.screen.origin;
        let band = px(12.);
        if p.y >= self.screen.size.height - band {
            Some("bottom")
        } else if p.y <= band {
            Some("top")
        } else if p.x <= band {
            Some("left")
        } else if p.x >= self.screen.size.width - band {
            Some("right")
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::point;

    #[test]
    fn letterbox_ignores_bars_but_drag_release_clamps() {
        let area = Bounds::new(point(px(10.), px(20.)), size(px(200.), px(200.)));
        let view = Viewport {
            screen: fit(area, size(200., 100.), 1.5).0,
            device: None,
        };
        assert_eq!(
            view.normalized(point(px(110.), px(120.)), false),
            Some(Pointer { x: 0.5, y: 0.5 })
        );
        let outside = point(px(10.), px(45.));
        assert_eq!(view.normalized(outside, false), None);
        assert_eq!(
            view.normalized(outside, true),
            Some(Pointer { x: 0., y: 0. })
        );
        assert_eq!(view.edge(view.screen.bottom_right()), Some("bottom"));
        assert_eq!(view.edge(view.screen.center()), None);
    }

    #[test]
    fn asymmetric_stripes_rotate_as_one_display_without_rounding_the_joins() {
        let area = Bounds::new(point(px(5.), px(8.)), size(px(200.), px(300.)));
        let radius = px(7.);
        for turns in 0..4 {
            let picture = Picture {
                timing: None,
                width: 200,
                height: 300,
                turns,
                stripes: Vec::new(),
            };
            let (first, a) = picture.stripe(area, radius, 0, 180);
            let (last, b) = picture.stripe(area, radius, 180, 120);
            assert_eq!(first.union(&last), area);
            match turns {
                0 => {
                    assert_eq!(first.bottom(), last.top());
                    assert_eq!(a.top_right, radius);
                    assert_eq!(b.top_right, px(0.));
                }
                1 => {
                    assert_eq!(last.right(), first.left());
                    assert_eq!(b.top_left, radius);
                    assert_eq!(a.top_left, px(0.));
                }
                2 => {
                    assert_eq!(last.bottom(), first.top());
                    assert_eq!(b.top_right, radius);
                    assert_eq!(a.top_left, px(0.));
                }
                _ => {
                    assert_eq!(first.right(), last.left());
                    assert_eq!(a.top_left, radius);
                    assert_eq!(b.top_left, px(0.));
                }
            }
        }
    }
}
