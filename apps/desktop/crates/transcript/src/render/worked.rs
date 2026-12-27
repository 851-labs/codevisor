use crate::rows::{Row, TimelineMarks, TimelinePart};
use desktop_ui::{column, row, system_icon};
use gpui::{
    Animation, AnimationExt, AnyElement, App, Bounds, Div, FontWeight, Pixels, canvas, div, fill,
    point, prelude::*, px, size,
};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

const COLUMN: f32 = 18.;
const SPACING: f32 = 8.;
pub(super) const GUTTER: f32 = COLUMN + SPACING;
const ICON: u8 = 14;
const GLYPH: u8 = 13;
pub(super) const LINE_HEIGHT: f32 = 18.;
const PADDING: f32 = 6.;
const NODE_Y: f32 = PADDING + 8.;
const DOT: f32 = 5.;
const CLEARANCE: f32 = 2.5;
const RAIL_WIDTH: f32 = 1.5;

pub(crate) fn secondary(cx: &App) -> gpui::Hsla {
    if cx.theme().is_dark() {
        cx.theme().muted_foreground
    } else {
        gpui::rgb(0x808080).into()
    }
}
pub(super) const TOGGLE_HEIGHT: f32 = LINE_HEIGHT + PADDING * 2.;

pub(crate) const ACTION_HEIGHT: f32 = 14.;
const ACTION_MARGIN: f32 = 22.;

impl TimelineMarks {
    pub(super) fn frame(self, message: &Row, body: AnyElement) -> AnyElement {
        let margin = if message.is_commentary() {
            ACTION_MARGIN
        } else {
            0.
        };
        let (leading, top, bottom) = self.insets(message.depth);
        column()
            .relative()
            .min_w_0()
            .when(margin > 0., |frame| {
                frame
                    .group("message")
                    .ml(px(-margin))
                    .min_h(px(ACTION_HEIGHT * 2.))
            })
            .pl(px(leading + margin))
            .pt(px(top))
            .pb(px(bottom))
            .child(self.rail().left(px(margin)))
            .child(body)
            .into_any_element()
    }

    pub(crate) fn action_offset(self, depth: usize) -> (f32, f32) {
        let (leading, top, _) = self.insets(depth);
        (-leading - ACTION_MARGIN, -top)
    }

    fn insets(self, depth: usize) -> (f32, f32, f32) {
        let bottom = if self.ends_line { PADDING } else { 0. };
        match self.part {
            TimelinePart::Commentary | TimelinePart::Thinking => (GUTTER, PADDING, bottom),
            TimelinePart::Icon => (0., PADDING, bottom),
            TimelinePart::Detail { first } => {
                let gap = if first { 2. } else { 8. };
                (depth as f32 * GUTTER, gap, bottom * 2.)
            }
        }
    }

    fn rail(self) -> impl IntoElement + Styled {
        canvas(
            |_, _, _| (),
            move |bounds, _, window, cx| {
                let rail = cx.theme().foreground.opacity(0.18);
                for segment in self.segments(bounds).into_iter().flatten() {
                    window.paint_quad(fill(segment, rail));
                }
                if let Some(dot) = self.dot(bounds) {
                    window.paint_quad(
                        fill(dot, cx.theme().muted_foreground).corner_radii(px(DOT / 2.)),
                    );
                }
            },
        )
        .absolute()
        .top_0()
        .bottom_0()
        .w(px(COLUMN))
    }

    fn dot(self, bounds: Bounds<Pixels>) -> Option<Bounds<Pixels>> {
        matches!(self.part, TimelinePart::Commentary | TimelinePart::Thinking).then(|| {
            let center = bounds.origin + point(px(COLUMN / 2.), px(NODE_Y));
            Bounds::centered_at(center, size(px(DOT), px(DOT)))
        })
    }

    fn segments(self, bounds: Bounds<Pixels>) -> [Option<Bounds<Pixels>>; 2] {
        let x = bounds.left() + px((COLUMN - RAIL_WIDTH) / 2.);
        let segment = |start, end| Bounds::new(point(x, start), size(px(RAIL_WIDTH), end - start));
        let diameter = match self.part {
            TimelinePart::Commentary => DOT,
            TimelinePart::Thinking | TimelinePart::Icon => f32::from(ICON),
            TimelinePart::Detail { .. } => {
                return [
                    self.rail_below
                        .then(|| segment(bounds.top(), bounds.bottom())),
                    None,
                ];
            }
        };
        let center = bounds.top() + px(NODE_Y);
        let gap = px(diameter / 2. + CLEARANCE);
        [
            self.rail_above.then(|| segment(bounds.top(), center - gap)),
            self.rail_below
                .then(|| segment(center + gap, bounds.bottom())),
        ]
    }
}

pub(super) fn line(node: impl IntoElement, disclosure: Option<bool>, cx: &App) -> Div {
    let slot = row()
        .relative()
        .flex_none()
        .w(px(COLUMN))
        .h(px((NODE_Y - PADDING) * 2.))
        .justify_center();
    let slot = match disclosure {
        None => slot.child(node),
        Some(true) => slot.child(indicator(true)),
        Some(false) => slot
            .child(
                row()
                    .group_hover("worked-tool", |s| s.invisible())
                    .child(node),
            )
            .child(
                row()
                    .absolute()
                    .inset_0()
                    .justify_center()
                    .invisible()
                    .group_hover("worked-tool", |s| s.visible())
                    .child(indicator(false)),
            ),
    };
    row()
        .w_full()
        .min_w_0()
        .items_start()
        .min_h(px(LINE_HEIGHT))
        .line_height(px(LINE_HEIGHT))
        .gap(px(SPACING))
        .text_color(secondary(cx))
        .when(disclosure.is_some(), |line| line.group("worked-tool"))
        .child(slot)
}

pub(super) fn indicator(expanded: bool) -> Div {
    let (symbol, fallback) = if expanded {
        ("chevron.down", IconName::ChevronDown)
    } else {
        ("chevron.right", IconName::ChevronRight)
    };
    row().flex_none().opacity(0.5).child(
        system_icon(symbol, fallback, 10)
            .natural_size()
            .weight(FontWeight::SEMIBOLD),
    )
}

pub(super) fn glyph(symbol: &'static str, fallback: IconName) -> AnyElement {
    system_icon(symbol, fallback, ICON)
        .points(GLYPH)
        .natural_size()
        .into_any_element()
}

pub(super) fn label(text: &str, active: bool, cx: &App) -> AnyElement {
    let label = div().min_w_0().truncate().child(text.to_owned());
    if !active || cx.reduce_motion() {
        return label.into_any_element();
    }
    let pulse = Animation::new(std::time::Duration::from_millis(1400))
        .repeat_synced()
        .with_max_fps(12.);
    label
        .with_animation("worked-activity", pulse, |label, t| {
            label.opacity(0.85 + 0.15 * (t * std::f32::consts::TAU).cos())
        })
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bounds(x: f32, y: f32, w: f32, h: f32) -> Bounds<Pixels> {
        Bounds::new(point(px(x), px(y)), size(px(w), px(h)))
    }

    #[test]
    fn wrapped_commentary_draws_one_dot_and_joins_both_neighbors_at_the_measured_edges() {
        let marks = TimelineMarks {
            part: TimelinePart::Commentary,
            rail_above: true,
            rail_below: true,
            ends_line: true,
        };
        assert_eq!(marks.insets(0), (26., 6., 6.));
        let frame = bounds(30., 100., 18., 88.);
        assert_eq!(marks.dot(frame), Some(bounds(36.5, 111.5, 5., 5.)));
        assert_eq!(
            marks.segments(frame),
            [
                Some(bounds(38.25, 100., 1.5, 9.)),
                Some(bounds(38.25, 119., 1.5, 69.)),
            ]
        );
        let only = TimelineMarks {
            rail_above: false,
            rail_below: false,
            ..marks
        };
        assert_eq!(only.segments(frame), [None, None]);
    }

    #[test]
    fn tools_clear_the_icon_and_carry_the_rail_through_expanded_calls() {
        let tool = TimelineMarks {
            part: TimelinePart::Icon,
            rail_above: true,
            rail_below: true,
            ends_line: false,
        };
        let frame = bounds(0., 0., 18., 24.);
        assert_eq!(tool.insets(0), (0., 6., 0.));
        assert_eq!(tool.dot(frame), None);
        assert_eq!(
            tool.segments(frame),
            [
                Some(bounds(8.25, 0., 1.5, 4.5)),
                Some(bounds(8.25, 23.5, 1.5, 0.5)),
            ]
        );
        let first = TimelineMarks {
            part: TimelinePart::Detail { first: true },
            ..tool
        };
        let last = TimelineMarks {
            part: TimelinePart::Detail { first: false },
            ends_line: true,
            ..tool
        };
        assert_eq!(first.insets(1), (26., 2., 0.));
        assert_eq!(last.insets(1), (26., 8., 12.));
        for detail in [first, last] {
            assert_eq!(detail.dot(frame), None);
            assert_eq!(
                detail.segments(frame),
                [Some(bounds(8.25, 0., 1.5, 24.)), None]
            );
        }
        let thinking = TimelineMarks {
            part: TimelinePart::Thinking,
            rail_below: false,
            ends_line: true,
            ..tool
        };
        assert_eq!(thinking.dot(frame), Some(bounds(6.5, 11.5, 5., 5.)));
        assert_eq!(
            thinking.segments(frame),
            [Some(bounds(8.25, 0., 1.5, 4.5)), None]
        );
    }
}
