use gpui::{
    App, Bounds, ContentMask, Div, Pixels, Point, Styled, Window, div, fill, outline, point, px,
    size,
};
use gpui_component::ActiveTheme;
use std::rc::Weak;

pub struct Cancellation {
    _escape: gpui::Subscription,
    _activation: gpui::Subscription,
}

impl Cancellation {
    pub fn observe<T: 'static, L: 'static>(
        window: &mut Window,
        cx: &mut gpui::Context<T>,
        active: Weak<L>,
    ) -> Self {
        let source = window.window_handle();
        let lift = active.clone();
        let escape = cx.intercept_keystrokes(move |event, window, cx| {
            if event.keystroke.key == "escape"
                && source == window.window_handle()
                && lift.upgrade().is_some()
                && cx.stop_active_drag(window)
            {
                window.prevent_default();
                cx.stop_propagation();
            }
        });
        let activation = cx.observe_window_activation(window, move |_, window, cx| {
            if !window.is_window_active() && active.upgrade().is_some() {
                cx.stop_active_drag(window);
            }
        });
        Self {
            _escape: escape,
            _activation: activation,
        }
    }
}

#[cfg(test)]
mod tests;

#[derive(Clone, Copy)]
pub struct Lift {
    frame: Bounds<Pixels>,
    press: Point<Pixels>,
    cursor_offset: Point<Pixels>,
}

impl Lift {
    pub fn new(frame: Bounds<Pixels>, press: Point<Pixels>, cursor_offset: Point<Pixels>) -> Self {
        Self {
            frame,
            press,
            cursor_offset,
        }
    }

    pub fn bounds(self, mouse: Point<Pixels>) -> Bounds<Pixels> {
        let mut frame = self.frame;
        frame.origin.y += mouse.y - self.press.y;
        frame
    }

    fn offset(self, mouse: Point<Pixels>) -> Point<Pixels> {
        self.bounds(mouse).origin - (mouse - self.cursor_offset)
    }

    pub fn ghost(self, mouse: Point<Pixels>, cx: &App) -> Div {
        let offset = self.offset(mouse);
        let body = div()
            .relative()
            .left(offset.x)
            .top(offset.y)
            .w(self.frame.size.width)
            .h(self.frame.size.height)
            .text_color(cx.theme().foreground);
        crate::material::sidebar_lift(body, cx)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Cue {
    Header(Bounds<Pixels>),
    Line(Bounds<Pixels>),
}

impl Cue {
    pub fn paint(self, bounds: Bounds<Pixels>, window: &mut Window, cx: &App) {
        window.with_content_mask(Some(ContentMask { bounds }), |window| match self {
            Self::Header(frame) => {
                window.paint_quad(
                    fill(frame, cx.theme().muted_foreground.opacity(0.12)).corner_radii(px(6.)),
                );
            }
            Self::Line(frame) => {
                let color = cx.theme().primary;
                let x = frame.left();
                let y = frame.top();
                let circle = Bounds::new(point(x, y - px(3.5)), size(px(7.), px(7.)));
                window.paint_quad(
                    outline(circle, color, Default::default())
                        .corner_radii(px(3.5))
                        .border_widths(px(2.)),
                );
                let line = Bounds::new(
                    point(x + px(7.), y - px(1.)),
                    size((frame.size.width - px(7.)).max(px(0.)), px(2.)),
                );
                window.paint_quad(fill(line, color));
            }
        });
    }
}

#[derive(Clone, Copy)]
pub struct Slot {
    pub span: Bounds<Pixels>,
    pub header: bool,
    pub current_header: bool,
}

impl Slot {
    pub fn row(span: Bounds<Pixels>) -> Self {
        Self {
            span,
            header: false,
            current_header: false,
        }
    }

    pub fn heading(span: Bounds<Pixels>, current: bool) -> Self {
        Self {
            span,
            header: true,
            current_header: current,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Destination {
    pub anchor: usize,
    pub after: bool,
    pub cue: Cue,
}

pub fn destination(
    slots: &[Slot],
    current: usize,
    center: Point<Pixels>,
    first_insertion: usize,
) -> Option<Destination> {
    if slots.len() <= 1 || current >= slots.len() || first_insertion >= slots.len() {
        return None;
    }
    let mut insertion = 0;
    for (index, slot) in slots.iter().enumerate() {
        if index == current {
            continue;
        }
        if slot.header && !slot.current_header && slot.span.contains(&center) {
            return Some(Destination {
                anchor: index,
                after: false,
                cue: Cue::Header(slot.span),
            });
        }
        if slot.span.center().y < center.y {
            insertion += 1;
        }
    }
    insertion = insertion.max(first_insertion);
    if insertion == current {
        return None;
    }
    let original = |index: usize| index + usize::from(index >= current);
    let previous = insertion.checked_sub(1).map(original);
    let next = (insertion < slots.len() - 1).then(|| original(insertion));
    let (anchor, after) = match (previous, next) {
        (Some(i), Some(j)) if slots[i].header && !slots[j].header => (j, false),
        (Some(i), _) => (i, true),
        (None, Some(j)) => (j, false),
        (None, None) => return None,
    };
    let mut line = slots[next.or(previous)?].span;
    line.origin.y = match (previous, next) {
        (Some(i), Some(j)) => (slots[i].span.bottom() + slots[j].span.top()) / 2.,
        (Some(i), None) => slots[i].span.bottom() + px(1.),
        _ => line.top() - px(1.),
    };
    line.size.height = px(0.);
    Some(Destination {
        anchor,
        after,
        cue: Cue::Line(line),
    })
}
