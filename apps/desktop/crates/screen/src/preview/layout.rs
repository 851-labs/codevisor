use crate::display::Rect;
use gpui::{Pixels, Point, Size, point, px, size};
use std::time::Instant;

const MARGIN: f32 = 12.;
const COMPOSER_PADDING: f32 = 24.;
const SHORT_SIDE: f32 = 120.;
const LONG_SIDE: f32 = 200.;
const WIDTH_FRACTION: f32 = 0.6;
const VELOCITY_WINDOW: f32 = 0.05;
const PROJECTION_SECONDS: f32 = 0.2;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Corner {
    TopLeft,
    #[default]
    TopRight,
    BottomLeft,
    BottomRight,
}

impl Corner {
    fn nearest(center: Point<Pixels>, available: Rect) -> Self {
        let mid = available.center();
        match (center.x < mid.x, center.y < mid.y) {
            (true, true) => Self::TopLeft,
            (false, true) => Self::TopRight,
            (true, false) => Self::BottomLeft,
            (false, false) => Self::BottomRight,
        }
    }

    pub fn reveal(self, bounds: Rect) -> Rect {
        let size = bounds.size.map(|n| n * 0.92);
        let x = match self {
            Self::TopLeft | Self::BottomLeft => bounds.left(),
            Self::TopRight | Self::BottomRight => bounds.right() - size.width,
        };
        let y = match self {
            Self::TopLeft | Self::TopRight => bounds.top(),
            Self::BottomLeft | Self::BottomRight => bounds.bottom() - size.height,
        };
        Rect::new(point(x, y), size)
    }
}

#[derive(Clone, Copy, Default)]
pub(super) struct Position {
    pub corner: Corner,
    pub area: Option<f32>,
}

#[derive(Clone, Copy)]
pub(super) struct Handle(pub i8, pub i8);

pub(super) struct Placement {
    pub position: Position,
    pub container: Size<Pixels>,
    pub composer_height: Pixels,
    pub press: Point<Pixels>,
    drag: Option<Adjustment>,
}

#[derive(Clone, Copy)]
enum Adjustment {
    Move(Movement),
    Resize(f32),
}

#[derive(Clone, Copy)]
struct Movement {
    bounds: Rect,
    velocity: Point<Pixels>,
    at: Instant,
}

impl Movement {
    fn sample(bounds: Rect, at: Instant, previous: Option<Adjustment>) -> Self {
        let velocity = if let Some(Adjustment::Move(last)) = previous {
            let elapsed = at.duration_since(last.at).as_secs_f32();
            let offset = bounds.origin - last.bounds.origin;
            (last.velocity * VELOCITY_WINDOW + offset) / (VELOCITY_WINDOW + elapsed)
        } else {
            Point::default()
        };
        Self {
            bounds,
            velocity,
            at,
        }
    }

    fn projected_center(&self, now: Instant) -> Point<Pixels> {
        let elapsed = now.duration_since(self.at).as_secs_f32();
        let remaining = PROJECTION_SECONDS * (-elapsed / VELOCITY_WINDOW).exp();
        self.bounds.center() + self.velocity * remaining
    }
}

impl Placement {
    pub fn new(position: Position) -> Self {
        Self {
            position,
            container: Size::default(),
            composer_height: px(0.),
            press: Point::default(),
            drag: None,
        }
    }

    pub fn frame(&self, aspect: f32) -> Rect {
        let available = self.available();
        let area = match self.drag {
            Some(Adjustment::Resize(area)) => Some(area),
            _ => self.position.area,
        };
        let size = card_size(available.size, area, aspect);
        let right = (available.right() - size.width).max(available.left());
        let bottom = (available.bottom() - size.height).max(available.top());
        let origin = match self.drag {
            Some(Adjustment::Move(movement)) => point(
                movement.bounds.left().clamp(available.left(), right),
                movement.bounds.top().clamp(available.top(), bottom),
            ),
            _ => match self.position.corner {
                Corner::TopLeft => available.origin,
                Corner::TopRight => point(right, available.top()),
                Corner::BottomLeft => point(available.left(), bottom),
                Corner::BottomRight => point(right, bottom),
            },
        };
        Rect::new(origin, size)
    }

    pub fn drag(
        &mut self,
        handle: Handle,
        start: Rect,
        aspect: f32,
        pointer: Point<Pixels>,
        now: Instant,
    ) {
        let delta = pointer - self.press;
        self.drag = Some(match handle {
            Handle(0, 0) => {
                let bounds = Rect::new(start.origin + delta, start.size);
                Adjustment::Move(Movement::sample(bounds, now, self.drag))
            }
            Handle(x, y) => {
                let dx = f32::from(x) * delta.x.as_f32();
                let dy = f32::from(y) * delta.y.as_f32() * aspect;
                let change = if dx.abs() >= dy.abs() { dx } else { dy };
                let width = (start.size.width.as_f32() + change).max(1.);
                Adjustment::Resize(width * width / aspect)
            }
        });
    }

    pub fn finish_drag(&mut self, now: Instant) -> bool {
        match self.drag.take() {
            Some(Adjustment::Move(movement)) => {
                self.position.corner =
                    Corner::nearest(movement.projected_center(now), self.available());
            }
            Some(Adjustment::Resize(area)) => self.position.area = Some(area),
            None => return false,
        }
        true
    }

    pub fn dragging(&self) -> bool {
        self.drag.is_some()
    }

    pub fn cancel_drag(&mut self) {
        self.drag = None;
    }

    fn available(&self) -> Rect {
        let margin = px(MARGIN);
        let dock = (self.composer_height - px(COMPOSER_PADDING)).max(px(0.));
        Rect::new(
            point(margin, margin),
            size(
                (self.container.width - margin * 2.).max(px(0.)),
                (self.container.height - margin * 2. - dock).max(px(0.)),
            ),
        )
    }
}

fn card_size(available: Size<Pixels>, area: Option<f32>, aspect: f32) -> Size<Pixels> {
    let width = area
        .filter(|a| a.is_finite() && *a > 0.)
        .map_or_else(|| 320_f32.min(260. * aspect), |a| (a * aspect).sqrt());
    let min = if aspect >= 1. {
        LONG_SIDE.max(SHORT_SIDE * aspect)
    } else {
        SHORT_SIDE.max(LONG_SIDE * aspect)
    };
    let limit = available.width.as_f32() * WIDTH_FRACTION;
    let max = limit.min(available.height.as_f32() * aspect);
    let width = width.clamp(min, max.max(min));
    let height = (width / aspect).max(SHORT_SIDE);
    size(
        px(width.min(limit.max(SHORT_SIDE)).round()).min(available.width),
        px(height.min(available.height.as_f32()).round()).min(available.height),
    )
}
