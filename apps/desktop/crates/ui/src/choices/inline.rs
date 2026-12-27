use super::{Pick, Picker, search_field};
use crate::{Activate, material, row, system_icon};
use gpui::{App, Context, Entity, IntoElement, Role, div, prelude::*, px};
use gpui_component::{
    ActiveTheme,
    input::{Input, InputState},
};

pub fn inline_search(input: &Entity<InputState>, label: &'static str, cx: &App) -> Input {
    search_field(input, label, cx)
        .prefix(
            system_icon("magnifyingglass", gpui_component::IconName::Search, 15)
                .points(12)
                .natural_size()
                .color(material::label(cx).opacity(0.58)),
        )
        .pl(px(11.))
        .gap(px(8.))
        .pb(px(1.))
        .border_color(material::label(cx).opacity(0.04))
        .bg(material::label(cx).opacity(0.11))
        .when(!cx.theme().is_dark(), |input| {
            input
                .border_color(material::label(cx).opacity(0.012))
                .bg(gpui::linear_gradient(
                    180.,
                    gpui::linear_color_stop(gpui::rgb(0xe0e0e0), 0.22),
                    gpui::linear_color_stop(gpui::rgb(0xe5e5e5), 0.62),
                ))
        })
}

pub fn highlight(cx: &App) -> gpui::Hsla {
    if cx.theme().is_dark() {
        cx.theme().primary
    } else {
        gpui::rgb(0x0278fc).into()
    }
}

impl Picker {
    pub(super) fn inline_row(&self, index: usize, cx: &Context<Self>) -> impl IntoElement {
        let key = self.matches[index];
        let item = &self.items[key];
        let active = self.cursor == index;
        let revision = self.revision;
        let bottom = index + 1 == self.items.len();
        row()
            .id(("choice", key))
            .role(Role::ListBoxOption)
            .aria_label(item.label.clone())
            .aria_selected(active)
            .aria_position_in_set(index + 1)
            .aria_size_of_set(self.matches.len())
            .cursor_pointer()
            .w_full()
            .h(px(24.))
            .px(px(11.))
            .gap(px(8.))
            .rounded(px(5.))
            .when(bottom, |row| row.rounded_b(px(14.)))
            .text_size(px(13.))
            .text_color(material::label(cx))
            .when(active, |row| {
                row.bg(highlight(cx))
                    .text_color(gpui::white())
                    .aria_active_descendant()
            })
            .when_some(item.icon.as_ref(), |row, icon| {
                row.child(
                    div()
                        .size(px(16.))
                        .flex_none()
                        .when(!active, |d| d.text_color(material::secondary(cx)))
                        .child(icon(16.)),
                )
            })
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .pt(px(2.))
                    .child(item.label.clone()),
            )
            .on_mouse_move(
                cx.listener(move |this, event: &gpui::MouseMoveEvent, _, cx| {
                    if revision != this.revision
                        || this.matches.get(index) != Some(&key)
                        || event.position == this.parked
                    {
                        return;
                    }
                    this.parked = event.position;
                    if this.cursor != index {
                        this.cursor = index;
                        cx.notify();
                    }
                }),
            )
            .on_activate(cx.listener(move |this, _, _, cx| {
                if revision == this.revision && this.matches.get(index) == Some(&key) {
                    cx.emit(Pick::Selected(key));
                }
            }))
    }
}
