use alacritty_terminal::{grid::Scroll, index::Point as CellPoint, term::TermMode};
use gpui::{ScrollDelta, ScrollEvent, TouchPhase};

use super::mouse_sequence;
use crate::{engine::Command, paint::Geometry, screen::Local};

#[derive(Default)]
pub(super) struct Wheel {
    x: f32,
    y: f32,
    reporting: bool,
}

impl Wheel {
    pub fn command(
        &mut self,
        e: &ScrollEvent,
        geometry: Geometry,
        mac_scale: Option<f32>,
        mode: TermMode,
        cell: CellPoint<usize>,
    ) -> Option<Command> {
        let reporting = !e.modifiers.shift && mode.intersects(TermMode::MOUSE_MODE);
        if matches!(e.touch_phase, TouchPhase::Started | TouchPhase::Cancelled)
            || self.reporting != reporting
        {
            *self = Self {
                reporting,
                ..Self::default()
            };
        }
        if e.touch_phase == TouchPhase::Cancelled {
            return None;
        }
        let (dx, dy) = match e.delta {
            ScrollDelta::Pixels(delta) => {
                // Swift doubles precise AppKit deltas before Ghostty divides by
                // the cell size in backing pixels. GPUI geometry is in points.
                let factor = mac_scale.map_or(1., |scale| 2. / scale);
                (
                    delta.x / geometry.width * factor,
                    delta.y / geometry.height * factor,
                )
            }
            ScrollDelta::Lines(delta) if mac_scale.is_some() => {
                let dy = if delta.y == 0. {
                    0.
                } else {
                    delta.y.signum() * delta.y.abs().max(1.) * 3.
                };
                (delta.x.round(), dy)
            }
            // GPUI's Linux and Windows backends already convert wheel ticks to lines.
            ScrollDelta::Lines(delta) => (delta.x, delta.y),
        };
        let lines = accumulate(&mut self.y, dy);
        if reporting {
            let cols = accumulate(&mut self.x, dx);
            let mut data = String::new();
            for (count, code) in [
                (lines, if lines > 0 { 64 } else { 65 }),
                (cols, if cols > 0 { 66 } else { 67 }),
            ] {
                if count != 0 {
                    let seq = mouse_sequence(mode, code, cell, false, e.modifiers);
                    data.push_str(&seq.repeat(count.unsigned_abs() as usize));
                }
            }
            return (!data.is_empty()).then_some(Command::Mouse(data));
        }
        if lines == 0 {
            return None;
        }
        if !e.modifiers.shift && mode.contains(TermMode::ALT_SCREEN | TermMode::ALTERNATE_SCROLL) {
            let prefix = if mode.contains(TermMode::APP_CURSOR) {
                'O'
            } else {
                '['
            };
            let arrow = if lines > 0 { 'A' } else { 'B' };
            let data = format!("\x1b{prefix}{arrow}").repeat(lines.unsigned_abs() as usize);
            return Some(Command::Mouse(data));
        }
        Some(Command::Local(Local::Scroll(Scroll::Delta(lines))))
    }
}

fn accumulate(pending: &mut f32, delta: f32) -> i32 {
    let total = *pending + delta;
    *pending = total.fract();
    (total as i32).clamp(-100, 100)
}

#[cfg(test)]
mod tests {
    use super::*;
    use alacritty_terminal::index::Column;
    use gpui::{TouchPhase, point, px};

    fn wheel(
        wheel: &mut Wheel,
        event: &ScrollEvent,
        mac_scale: Option<f32>,
        mode: TermMode,
    ) -> Option<Command> {
        let geometry = Geometry {
            width: px(7.),
            height: px(16.),
            ..Geometry::default()
        };
        wheel.command(
            event,
            geometry,
            mac_scale,
            mode,
            CellPoint::new(2, Column(1)),
        )
    }

    #[test]
    fn physical_notches_are_scaled_exactly_once_on_each_platform() {
        for (mac_scale, lines, expected) in [(Some(2.), 0.1, 3), (Some(1.), -2., -6), (None, 3., 3)]
        {
            let event = ScrollEvent {
                delta: ScrollDelta::Lines(point(0., lines)),
                ..ScrollEvent::default()
            };
            let result = wheel(&mut Wheel::default(), &event, mac_scale, TermMode::NONE);
            assert!(
                matches!(result, Some(Command::Local(Local::Scroll(Scroll::Delta(n)))) if n == expected)
            );
        }
    }

    #[test]
    fn precise_scroll_accumulates_to_physical_cells_and_resets_cancelled_gestures() {
        let mut state = Wheel::default();
        let mut event = ScrollEvent {
            delta: ScrollDelta::Pixels(point(px(0.), px(4.))),
            ..ScrollEvent::default()
        };
        let mut scroll = |e: &ScrollEvent| wheel(&mut state, e, Some(1.), TermMode::NONE);
        assert!(scroll(&event).is_none());
        event.touch_phase = TouchPhase::Cancelled;
        event.delta = ScrollDelta::default();
        assert!(scroll(&event).is_none());
        event.touch_phase = TouchPhase::Moved;
        event.delta = ScrollDelta::Pixels(point(px(0.), px(4.)));
        assert!(scroll(&event).is_none());
        assert!(matches!(
            scroll(&event),
            Some(Command::Local(Local::Scroll(Scroll::Delta(1))))
        ));
    }

    #[test]
    fn scroll_routes_both_axes_to_a_tui_and_shift_bypasses_capture() {
        let mut state = Wheel::default();
        let mut e = ScrollEvent {
            delta: ScrollDelta::Pixels(point(px(7.), px(-16.))),
            ..ScrollEvent::default()
        };
        let mode = TermMode::MOUSE_REPORT_CLICK | TermMode::SGR_MOUSE;
        assert!(
            matches!(wheel(&mut state, &e, Some(2.), mode), Some(Command::Mouse(s)) if s == "\x1b[<65;2;3M\x1b[<66;2;3M")
        );
        e.modifiers.shift = true;
        assert!(matches!(
            wheel(&mut state, &e, Some(2.), mode),
            Some(Command::Local(Local::Scroll(Scroll::Delta(-1))))
        ));
        e.modifiers.shift = false;
        e.delta = ScrollDelta::Lines(point(-1., 0.));
        assert!(
            matches!(wheel(&mut state, &e, Some(2.), mode), Some(Command::Mouse(s)) if s == "\x1b[<67;2;3M")
        );
        e.delta = ScrollDelta::Lines(point(0., 2.));
        let alt = TermMode::ALT_SCREEN | TermMode::ALTERNATE_SCROLL | TermMode::APP_CURSOR;
        assert!(
            matches!(wheel(&mut state, &e, None, alt), Some(Command::Mouse(s)) if s == "\x1bOA\x1bOA")
        );
    }
}
