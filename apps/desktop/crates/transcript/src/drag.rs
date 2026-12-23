use crate::{TranscriptPane, rows::Line};
use gpui::{App, Context, MouseButton, Pixels, Point, Window, canvas, point, prelude::*, px};
use gpui_base::TextSelection;
use std::{ops::Range, sync::Arc};

// A GPUI text selection belongs to the mounted views. Once a drag crosses
// the viewport, keep its two rendered endpoints, projecting intervening rows
// only when asked to copy or quote them.
#[derive(Clone, Debug)]
pub(crate) struct Endpoint {
    id: String,
    index: usize,
    offset: usize,
    text: Arc<str>,
}

impl Endpoint {
    pub fn new(index: usize, id: &str, offset: usize, rendered: &str) -> Self {
        Self {
            id: id.to_owned(),
            index,
            offset: rendered.floor_char_boundary(offset),
            text: rendered.into(),
        }
    }

    pub fn remap(&mut self, lines: &[Line]) -> bool {
        if lines
            .get(self.index)
            .is_some_and(|line| line.id() == self.id)
        {
            return true;
        }
        let Some(index) = lines.iter().position(|line| line.id() == self.id) else {
            return false;
        };
        self.index = index;
        true
    }
}

#[derive(Clone, Debug)]
pub(crate) enum Extent {
    All,
    Span { start: Endpoint, end: Endpoint },
}

impl Extent {
    pub fn between(a: Endpoint, b: Endpoint) -> Self {
        let (start, end) = if (a.index, a.offset) <= (b.index, b.offset) {
            (a, b)
        } else {
            (b, a)
        };
        Self::Span { start, end }
    }

    pub fn remap(&mut self, lines: &[Line]) -> bool {
        match self {
            Self::All => true,
            Self::Span { start, end } => {
                start.remap(lines) && end.remap(lines) && start.index <= end.index
            }
        }
    }

    pub fn range(&self, index: usize) -> Option<Range<usize>> {
        let Self::Span { start, end } = self else {
            return Some(0..usize::MAX);
        };
        if index < start.index || index > end.index {
            return None;
        }
        let from = if index == start.index {
            start.offset
        } else {
            0
        };
        let to = if index == end.index {
            end.offset
        } else {
            usize::MAX
        };
        (from < to).then_some(from..to)
    }

    pub fn endpoint_text(&self, index: usize) -> Option<&str> {
        let Self::Span { start, end } = self else {
            return None;
        };
        let row = [start, end]
            .into_iter()
            .find(|point| point.index == index)?;
        let range = self.range(index)?;
        let part = row.text.get(range.start..range.end.min(row.text.len()))?;
        // GPUI's rendered text may include a final block terminator.
        Some(if range.end >= row.text.len() {
            part.trim_end_matches('\n')
        } else {
            part
        })
    }
}

fn scroll_distance(overshoot: Pixels) -> Pixels {
    if overshoot == px(0.) {
        return px(0.);
    }
    let step = (overshoot.abs() * 0.3).clamp(px(4.), px(48.));
    if overshoot < px(0.) { -step } else { step }
}

impl TranscriptPane {
    // Query only painted text. A gap between messages snaps to the closest
    // end of the neighboring text, including when the pointer is outside.
    fn endpoint(&self, position: Point<Pixels>, anchor: bool, cx: &App) -> Option<Endpoint> {
        let viewport = self.list.viewport_bounds();
        let first = self.list.logical_scroll_top().item_ix;
        let mut nearest = None;
        let mut distance = Pixels::MAX;
        for (index, line) in self.rows.iter().enumerate().skip(first) {
            let Some(item) = self.list.bounds_for_item(index) else {
                continue;
            };
            if item.top() >= viewport.bottom() {
                break;
            }
            let Some(state) = self.documents.get(line.id(), cx) else {
                continue;
            };
            let bounds = state.bounds().intersect(&viewport);
            if bounds.size.height <= px(1.)
                || bounds.size.width <= px(1.)
                || anchor && !bounds.contains(&position)
            {
                continue;
            }
            let hit = point(
                position.x.clamp(bounds.left(), bounds.right() - px(1.)),
                position.y.clamp(bounds.top(), bounds.bottom() - px(1.)),
            );
            let delta = (position.y - hit.y).abs();
            if delta >= distance {
                continue;
            }
            let Some(source) = state.source_offset_for_point(hit) else {
                continue;
            };
            let rendered = state.rendered_text();
            let offset = if position.y < bounds.top() && bounds.top() > viewport.top() {
                0
            } else if position.y >= bounds.bottom() && bounds.bottom() < viewport.bottom() {
                rendered.len()
            } else {
                rendered
                    .range_for_source(source.offset()..rendered.source().len())
                    .map_or(rendered.len(), |range| range.start)
            };
            distance = delta;
            nearest = Some((index, line.id(), offset, rendered));
            if delta == px(0.) {
                break;
            }
        }
        let (index, id, offset, text) = nearest?;
        Some(Endpoint::new(index, id, offset, text.as_str()))
    }

    pub(crate) fn selection_surface(&self, cx: &mut Context<Self>) -> gpui::Div {
        gpui::div()
            .relative()
            .flex_1()
            .min_h_0()
            .w_full()
            .overflow_hidden()
            .on_mouse_down(MouseButton::Left, cx.listener(Self::selection_started))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::selection_ended))
            .on_mouse_up_out(
                MouseButton::Left,
                cx.listener(|pane, event, window, cx| {
                    if pane.selection.anchor.is_some() {
                        pane.selection_ended(event, window, cx);
                    }
                }),
            )
            .children(self.drag_monitor(cx))
    }

    fn selection_started(
        &mut self,
        event: &gpui::MouseDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.reset_selection(cx);
        if event.click_count == 1
            && !event.modifiers.shift
            && TextSelection::is_selectable_at(event.position, window, cx)
        {
            self.selection.anchor = self.endpoint(event.position, true, cx);
            if self.selection.anchor.is_some() {
                cx.notify();
            }
        }
    }

    // Capture movement outside the list as well. This listener lives only for
    // the duration of a press that started on a transcript text surface.
    fn drag_monitor(&self, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        self.selection.anchor.as_ref()?;
        let pane = cx.weak_entity();
        Some(
            canvas(
                |_, _, _| (),
                move |_, _, window, _| {
                    window.on_mouse_event(
                        move |event: &gpui::MouseMoveEvent, phase, window, cx| {
                            if phase.capture() {
                                let _ = pane.update(cx, |pane, cx| {
                                    if event.pressed_button == Some(MouseButton::Left) {
                                        pane.drag_to(event.position, window, cx);
                                    } else {
                                        pane.selection.anchor = None;
                                    }
                                });
                            }
                        },
                    );
                },
            )
            .absolute(),
        )
    }

    fn drag_to(&mut self, position: Point<Pixels>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(anchor) = self.selection.anchor.as_ref() else {
            return;
        };
        let bounds = self.list.viewport_bounds();
        let overshoot = position.y - position.y.clamp(bounds.top(), bounds.bottom());
        if self.selection.extent.is_none() {
            if overshoot == px(0.)
                && self.list.item_is_above_viewport(anchor.index) != Some(true)
                && self.list.item_is_below_viewport(anchor.index) != Some(true)
            {
                return;
            }
            TextSelection::clear(window, cx);
            window.focus(&self.focus, cx);
        }
        if let Some(cursor) = self.endpoint(position, false, cx) {
            self.selection.extent = Some(Extent::between(anchor.clone(), cursor));
            cx.notify();
        }
        if !self.selection.scrolling && overshoot != px(0.) {
            self.selection.scrolling = true;
            cx.on_next_frame(window, Self::scroll_selection);
        }
    }

    fn scroll_selection(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.selection.scrolling = false;
        if self.selection.anchor.is_none() || !window.is_window_active() {
            return;
        }
        let position = window.mouse_position();
        let bounds = self.list.viewport_bounds();
        let distance =
            scroll_distance(position.y - position.y.clamp(bounds.top(), bounds.bottom()));
        if distance == px(0.) {
            return;
        }
        self.drag_to(position, window, cx);
        self.list.scroll_by(distance);
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn autoscroll_tracks_overshoot_with_swift_speed_limits() {
        for (distance, speed) in [(0., 0.), (1., 4.), (80., 24.), (500., 48.)] {
            assert_eq!(scroll_distance(px(distance)), px(speed));
            assert_eq!(scroll_distance(px(-distance)), px(-speed));
        }
    }
}
