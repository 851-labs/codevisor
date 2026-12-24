use super::movement::Movement;
use gpui::{Bounds, Pixels, Point, Size, point, px, size};
use std::{
    cell::Cell,
    rc::Rc,
    time::{Duration, Instant},
};

pub(crate) const HEADER: f32 = 26.;
const MIN_PLUGIN_WIDTH: f32 = 240.;
const WIDTH_FRACTION: f32 = 0.6;
const SHORT_SIDE: f32 = 120.;
const LONG_SIDE: f32 = 200.;

#[derive(Clone, Copy, Default)]
pub(super) struct Position {
    left: bool,
    bottom: bool,
    preview_area: Option<f32>,
    plugin_width: Option<Pixels>,
}

#[derive(Clone, Copy)]
enum Drag {
    Move(Movement),
    ResizePreview(f32),
    ResizePlugin(Pixels),
}

#[derive(Default)]
pub(crate) struct Placement {
    pub(super) area: Size<Pixels>,
    press: Option<(Point<Pixels>, Instant)>,
    position: Rc<Cell<Position>>,
    drag: Option<Drag>,
    pub(super) choosing: bool,
}

#[derive(Clone, Copy)]
pub(crate) enum Handle {
    Move,
    Resize(i8, i8),
}

#[derive(Clone, Copy)]
pub(crate) enum Content {
    Plugin(u16),
    Preview(f32),
}

impl Placement {
    pub(super) fn new(position: Rc<Cell<Position>>) -> Self {
        Self {
            position,
            ..Self::default()
        }
    }

    fn size(&self, content: Content) -> Size<Pixels> {
        let position = self.position.get();
        let available = self.area.width;
        let height = self.area.height;
        let (width, height) = match content {
            Content::Plugin(height) => {
                let max = (available * WIDTH_FRACTION).max(px(MIN_PLUGIN_WIDTH));
                let width = match self.drag {
                    Some(Drag::ResizePlugin(width)) => Some(width),
                    _ => position.plugin_width,
                }
                .unwrap_or(px(360.))
                .clamp(px(MIN_PLUGIN_WIDTH), max);
                (width.min(available), px(f32::from(height.max(80)) + HEADER))
            }
            Content::Preview(aspect) => {
                let aspect = valid_aspect(aspect);
                let min = if aspect >= 1. {
                    LONG_SIDE.max(SHORT_SIDE * aspect)
                } else {
                    SHORT_SIDE.max(LONG_SIDE * aspect)
                };
                let max = (available * WIDTH_FRACTION)
                    .max(px(SHORT_SIDE))
                    .min(available)
                    .min(height * aspect);
                let area = match self.drag {
                    Some(Drag::ResizePreview(area)) => Some(area),
                    _ => position.preview_area,
                };
                let width = area
                    .map(|area| px((area * aspect).sqrt()))
                    .unwrap_or(px(320_f32.min(260. * aspect)))
                    .max(px(min))
                    .min(max);
                (width, width / aspect)
            }
        };
        size(width, height.min(self.area.height))
    }

    pub fn frame(&self, content: Content) -> Bounds<Pixels> {
        let Size { width, height } = self.size(content);
        let right = self.area.width - width;
        let bottom = self.area.height - height;
        let position = self.position.get();
        let origin = match self.drag {
            Some(Drag::Move(movement)) => point(
                movement.frame.origin.x.clamp(px(0.), right),
                movement.frame.origin.y.clamp(px(0.), bottom),
            ),
            _ => point(
                if position.left { px(0.) } else { right },
                if position.bottom { bottom } else { px(0.) },
            ),
        };
        Bounds::new(origin, size(width, height))
    }

    pub(super) fn press(&mut self, point: Point<Pixels>) {
        self.cancel_drag();
        self.press = Some((point, Instant::now()));
    }

    pub(super) fn drag_to(
        &mut self,
        content: Content,
        handle: Handle,
        frame: Bounds<Pixels>,
        pointer: Point<Pixels>,
    ) {
        if let Some((start, time)) = self.press {
            self.drag(content, handle, frame, pointer - start, time.elapsed());
        }
    }

    pub(super) fn release(&mut self) -> bool {
        let Some((_, start)) = self.press.take() else {
            return false;
        };
        self.finish_drag(start.elapsed())
    }

    pub(super) fn drag(
        &mut self,
        content: Content,
        handle: Handle,
        frame: Bounds<Pixels>,
        delta: Point<Pixels>,
        elapsed: Duration,
    ) {
        self.drag = Some(match handle {
            Handle::Move => {
                let previous = match self.drag {
                    Some(Drag::Move(previous)) => Some(previous),
                    _ => None,
                };
                let bounds = Bounds::new(frame.origin + delta, frame.size);
                Drag::Move(Movement::sample(bounds, elapsed, previous))
            }
            Handle::Resize(x, y) => {
                let dx = delta.x.as_f32() * f32::from(x);
                let dy = delta.y.as_f32() * f32::from(y);
                content.resize(frame.size.width.as_f32(), dx, dy)
            }
        });
    }

    pub(super) fn finish_drag(&mut self, elapsed: Duration) -> bool {
        let Some(drag) = self.drag.take() else {
            return false;
        };
        let mut position = self.position.get();
        match drag {
            Drag::Move(movement) => {
                let center = movement.projected_center(elapsed);
                position.left = center.x < self.area.width * 0.5;
                position.bottom = center.y >= self.area.height * 0.5;
            }
            Drag::ResizePreview(area) => position.preview_area = Some(area),
            Drag::ResizePlugin(width) => position.plugin_width = Some(width),
        }
        self.position.set(position);
        true
    }

    pub(crate) fn resizing(&self) -> bool {
        matches!(
            self.drag,
            Some(Drag::ResizePreview(_) | Drag::ResizePlugin(_))
        )
    }

    pub(crate) fn custom_size(&self, content: Content) -> bool {
        let saved = self.position.get();
        match content {
            Content::Plugin(_) => saved.plugin_width.is_some(),
            Content::Preview(_) => saved.preview_area.is_some(),
        }
    }

    pub(crate) fn corner(&self) -> (bool, bool) {
        let position = self.position.get();
        (position.left, position.bottom)
    }

    pub fn reset_size(&mut self, content: Content) {
        self.cancel_drag();
        let mut position = self.position.get();
        match content {
            Content::Preview(_) => position.preview_area = None,
            Content::Plugin(_) => position.plugin_width = None,
        }
        self.position.set(position);
    }

    pub(crate) fn snap(&mut self, left: bool, bottom: bool) {
        self.position.set(Position {
            left,
            bottom,
            ..self.position.get()
        });
        self.cancel_drag();
    }

    pub(crate) fn cancel_drag(&mut self) {
        self.press = None;
        self.drag = None;
        self.choosing = false;
    }
}

impl Content {
    fn resize(self, start: f32, horizontal: f32, vertical: f32) -> Drag {
        let Self::Preview(aspect) = self else {
            return Drag::ResizePlugin(px((start + horizontal).max(MIN_PLUGIN_WIDTH)));
        };
        let aspect = valid_aspect(aspect);
        let vertical = vertical * aspect;
        let change = if horizontal.abs() >= vertical.abs() {
            horizontal
        } else {
            vertical
        };
        let width = (start + change).max(1.);
        Drag::ResizePreview(width.powi(2) / aspect)
    }
}

fn valid_aspect(aspect: f32) -> f32 {
    if aspect.is_finite() && aspect > 0. {
        aspect
    } else {
        1.6
    }
}

#[cfg(test)]
mod tests;
