use super::{FIND_CLEARANCE, TranscriptPane};
use desktop_ui::{material, row, source::TABULAR_DIGITS, system_icon};
use gpui::{Bounds, Context, Div, FontWeight, Pixels, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Disableable, IconName, Sizable,
    input::{Escape, Input},
};

const WIDTH: f32 = 340.;
const TRAILING: f32 = 16.;

fn avoid_covering(viewport: Bounds<Pixels>, document: Option<Bounds<Pixels>>) -> Pixels {
    let Some(text) = document else { return px(0.) };
    let bottom = text.bottom() - viewport.top();
    if text.right() <= viewport.right() - px(WIDTH + TRAILING)
        || text.top() >= viewport.top() + px(48.)
        || bottom <= px(12.)
        || bottom + px(FIND_CLEARANCE) > viewport.size.height
    {
        return px(0.);
    }
    bottom
}

impl TranscriptPane {
    fn position_find(&mut self, cx: &mut Context<Self>) {
        if !self.search.open {
            return;
        }
        let viewport = self.list.viewport_bounds();
        let active = self
            .search
            .results
            .current()
            .filter(|hit| {
                hit.locate(&self.rows)
                    .and_then(|index| self.list.bounds_for_item(index))
                    .is_some_and(|row| viewport.intersects(&row))
            })
            .and_then(|hit| self.documents.get(&hit.id, cx))
            .map(|text| text.bounds());
        let offset = avoid_covering(viewport, active);
        if offset != self.search.bar_offset {
            self.search.bar_offset = offset;
            cx.notify();
        }
    }

    pub(crate) fn find_bar(&self, cx: &mut Context<Self>) -> Div {
        let count = self.search.results.count;
        let pending = self.search.task.is_some() && self.search.results.query.is_empty();
        let label = if count == 0 {
            "No results".to_owned()
        } else {
            format!("{} of {count}", self.search.results.active + 1)
        };
        let primary = material::label(cx);
        let secondary = primary.opacity(0.49);
        let backdrop = if cx.theme().is_dark() {
            cx.theme().background.blend(primary.opacity(0.025))
        } else {
            cx.theme().background
        };
        let button =
            |id: &'static str, symbol, icon: IconName, label: &'static str, help: &'static str| {
                material::picker_button(id, cx)
                    .size(px(26.))
                    .p_0()
                    .flex_none()
                    .child(
                        system_icon(symbol, icon, 16)
                            .points(12)
                            .natural_size()
                            .weight(FontWeight::SEMIBOLD)
                            .color(if id == "close-find" {
                                primary.opacity(0.4)
                            } else if count == 0 {
                                secondary
                            } else {
                                primary
                            }),
                    )
                    .accessibility_label(label)
                    .tooltip(help)
            };
        let previous = button(
            "previous",
            "chevron.up",
            IconName::ChevronUp,
            "Previous match",
            "Previous match (⇧↩)",
        )
        .disabled(count == 0)
        .on_click(cx.listener(|pane, _, window, cx| pane.find_next(false, window, cx)));
        let next = button(
            "next",
            "chevron.down",
            IconName::ChevronDown,
            "Next match",
            "Next match (↩)",
        )
        .disabled(count == 0)
        .on_click(cx.listener(|pane, _, window, cx| pane.find_next(true, window, cx)));
        let input = Input::new(&self.search.input)
            .small()
            .aria_label("Find in chat")
            .appearance(false)
            .p_0()
            .gap(px(6.))
            .text_size(px(13.))
            .text_color(primary)
            .prefix(
                div().relative().top(px(1.)).child(
                    system_icon("magnifyingglass", IconName::Search, 15)
                        .points(13)
                        .natural_size()
                        .weight(FontWeight::MEDIUM)
                        .color(secondary),
                ),
            );
        let pane = cx.weak_entity();
        let controls = row()
            .relative()
            .occlude()
            .w(px(WIDTH))
            .max_w_full()
            .h(px(36.))
            .rounded_full()
            .gap(px(6.))
            .pl(px(12.))
            .pr(px(4.))
            .child(material::toolbar_plate(backdrop, cx).m(px(0.)))
            .capture_action(cx.listener(|pane, _: &Escape, window, cx| {
                pane.close_search(window, cx);
                cx.stop_propagation();
            }))
            .child(div().flex_1().min_w_0().child(input))
            .when(
                !pending && !self.search.input.read(cx).value().is_empty(),
                |bar| {
                    let spoken = if count == 0 {
                        label.clone()
                    } else {
                        format!("Match {label}")
                    };
                    bar.child(
                        div()
                            .id("chat-find-match")
                            .relative()
                            .top(px(1.))
                            .role(gpui::Role::Status)
                            .aria_label(spoken)
                            .font_features(TABULAR_DIGITS.clone())
                            .text_color(secondary)
                            .text_size(px(12.))
                            .whitespace_nowrap()
                            .child(label),
                    )
                },
            )
            .child(row().flex_none().child(previous).child(next))
            .child(
                button(
                    "close-find",
                    "xmark",
                    IconName::Close,
                    "Close find",
                    "Close (esc)",
                )
                .on_click(cx.listener(|pane, _, window, cx| pane.close_search(window, cx))),
            );
        row()
            .absolute()
            .top(self.search.bar_offset + px(12.))
            .w_full()
            .justify_end()
            .pr(px(TRAILING))
            .pl(px(4.))
            .child(controls)
            .on_children_prepainted(move |_, _, cx| {
                let pane = pane.clone();
                cx.defer(move |cx| {
                    let _ = pane.update(cx, |pane, cx| pane.position_find(cx));
                });
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{point, size};

    #[test]
    fn floating_find_only_moves_for_a_document_that_overlaps_the_bar() {
        let viewport = Bounds::new(point(px(270.), px(52.)), size(px(1010.), px(658.)));
        let text = |left, top, width| {
            Some(Bounds::new(
                point(px(left), px(top)),
                size(px(width), px(16.)),
            ))
        };
        assert_eq!(avoid_covering(viewport, None), px(0.));
        assert_eq!(avoid_covering(viewport, text(360., 80., 552.)), px(0.));
        assert_eq!(avoid_covering(viewport, text(920., 128., 260.)), px(0.));
        assert_eq!(avoid_covering(viewport, text(836., 88., 342.)), px(52.));
    }
}
