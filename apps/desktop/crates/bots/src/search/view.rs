use super::{Choice, KEY_CONTEXT, Kind, Movement, Picked, SearchMenu};
use desktop_ui::{column, icon, muted, row};
use gpui::{
    App, Context, Div, Focusable, Modifiers, Render, Role, ScrollStrategy, Window, div, prelude::*,
    px, uniform_list,
};
use gpui_component::{
    ActiveTheme, Sizable,
    input::{DeleteToEndOfLine, Enter, Escape, Input, MoveDown, MoveEnd, MoveHome, MoveUp},
    scroll::Scrollbar,
};
use gpui_kit_assets::IconName;
use std::ops::Range;

const HEIGHT: f32 = 24.;

impl Render for SearchMenu {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // Wait until the popover has recorded the previous focus for Escape.
        if std::mem::take(&mut self.focus_on_mount) {
            let focus = self.input.focus_handle(cx);
            window.defer(cx, move |window, cx| focus.focus(window, cx));
        }
        let kind = self.results.kind;
        let count = self.results.rows.len();
        let (width, height) = match kind {
            Kind::Bots => (440., 460.),
            Kind::Machines => (270., 430.),
        };
        let max_height =
            (f32::from(window.viewport_size().height) - 100.).clamp(HEIGHT, height - 41.);
        let width = (f32::from(window.viewport_size().width) - 48.).clamp(130., width - 10.);
        self.bindings(cx)
            .w(px(width))
            .gap(px(4.))
            .text_size(px(13.))
            .child(
                Input::new(&self.input)
                    .prefix(icon(IconName::Search, 14.))
                    .aria_label(kind.prompt())
                    .cleanable(true)
                    .small()
                    .h(px(28.)),
            )
            .when(count == 0, |popup| {
                popup.child(
                    row()
                        .h(px(64.))
                        .justify_center()
                        .child(muted(kind.empty(), cx)),
                )
            })
            .when(count > 0, |popup| {
                let list = uniform_list(
                    "options",
                    count,
                    cx.processor(|view, range: Range<usize>, _, cx| {
                        range.filter_map(|row| view.item(row, cx)).collect()
                    }),
                )
                .track_scroll(&self.scroll)
                .size_full();
                popup.child(
                    column()
                        .id("search-options")
                        .role(Role::ListBox)
                        .aria_label(kind.prompt())
                        .relative()
                        .w_full()
                        .h(px((count as f32 * HEIGHT).min(max_height)))
                        .child(list)
                        .child(Scrollbar::vertical(&self.scroll)),
                )
            })
    }
}

impl SearchMenu {
    fn bindings(&self, cx: &Context<Self>) -> Div {
        column()
            .key_context(KEY_CONTEXT)
            .capture_action(
                cx.listener(|menu, _: &MoveUp, w, cx| menu.move_to(Movement::Up, w, cx)),
            )
            .capture_action(
                cx.listener(|menu, _: &MoveDown, w, cx| menu.move_to(Movement::Down, w, cx)),
            )
            .capture_action(
                cx.listener(|menu, _: &MoveHome, w, cx| menu.move_to(Movement::First, w, cx)),
            )
            .capture_action(
                cx.listener(|menu, _: &MoveEnd, w, cx| menu.move_to(Movement::Last, w, cx)),
            )
            .capture_action(cx.listener(|menu, _: &DeleteToEndOfLine, w, cx| {
                if w.modifiers() == Modifiers::control() {
                    menu.move_to(Movement::Up, w, cx);
                }
            }))
            .capture_action(cx.listener(|menu, _: &Enter, w, cx| {
                if !menu.input.read(cx).is_composing() && !w.modifiers().modified() {
                    if let Some(index) = menu.results.highlighted {
                        menu.pick(index, cx);
                    }
                    cx.stop_propagation();
                }
            }))
            .capture_action(cx.listener(|menu, _: &Escape, _, cx| {
                if !menu.input.read(cx).is_composing() {
                    cx.emit(Picked(None));
                    cx.stop_propagation();
                }
            }))
    }

    fn move_to(&mut self, movement: Movement, window: &mut Window, cx: &mut Context<Self>) {
        let modifiers = window.modifiers();
        if self.input.read(cx).is_composing()
            || modifiers.platform
            || modifiers.alt
            || modifiers.shift
            || modifiers.control && matches!(movement, Movement::First | Movement::Last)
        {
            return;
        }
        self.results.navigate(movement);
        if let Some(i) = self.results.highlighted {
            self.scroll.scroll_to_item(i, ScrollStrategy::Nearest);
        }
        window.prevent_default();
        cx.stop_propagation();
        cx.notify();
    }

    fn item(&self, index: usize, cx: &mut Context<Self>) -> Option<gpui::AnyElement> {
        let choice = self.results.choice(index)?;
        let highlighted = self.results.highlighted == Some(index);
        let active = cx.theme().accent;
        let mut item = row()
            .id(choice.id.clone())
            .role(Role::ListBoxOption)
            .aria_label(choice.name.clone())
            .when(!choice.enabled, |d| d.aria_description("Offline"))
            .aria_selected(choice.checked || matches!(self.results.kind, Kind::Bots) && highlighted)
            .w_full()
            .h(px(HEIGHT))
            .px(px(11.))
            .gap(px(8.))
            .rounded(px(6.))
            .when(highlighted, |item| item.bg(active).aria_active_descendant())
            .when(matches!(self.results.kind, Kind::Machines), |item| {
                item.child(
                    row()
                        .w(px(14.))
                        .mr(px(-2.))
                        .flex_shrink_0()
                        .when(choice.checked, |slot| {
                            slot.child(icon(IconName::Check, 14.))
                        }),
                )
            })
            .child(self.graphic(choice, cx))
            .child(
                div()
                    .min_w_0()
                    .flex_1()
                    .truncate()
                    .child(choice.name.clone()),
            );
        if choice.enabled {
            item = item
                .cursor_pointer()
                .on_hover(cx.listener(move |menu, hovered, _, cx| {
                    let previous = menu.results.highlighted;
                    menu.results.hover(index, *hovered);
                    if previous != menu.results.highlighted {
                        cx.notify();
                    }
                }))
                .on_click(cx.listener(move |menu, _, _, cx| menu.pick(index, cx)));
        } else {
            item = item
                .opacity(0.5)
                .child(muted("Offline", cx).text_size(px(11.)));
        }
        Some(item.into_any_element())
    }

    fn graphic(&self, choice: &Choice, cx: &mut App) -> Div {
        if let Some(art) = &self.art {
            let portrait = choice
                .mascot
                .as_ref()
                .and_then(|look| art.portrait(look, cx));
            return crate::avatar::avatar(choice.icon, portrait, 18.);
        }
        row()
            .size(px(16.))
            .justify_center()
            .flex_shrink_0()
            .child(icon(choice.icon, 16.))
    }

    fn pick(&self, index: usize, cx: &mut Context<Self>) {
        if let Some(choice) = self.results.choice(index).filter(|c| c.enabled) {
            cx.emit(Picked(Some(choice.id.clone())));
        }
    }
}
