use super::{Choice, KEY_CONTEXT, Kind, Movement, Picked, SearchMenu};
use desktop_ui::{column, icon, muted, row};
use gpui::{
    App, Context, Div, Focusable, KeyDownEvent, Modifiers, Render, Role, ScrollStrategy, Window,
    div, prelude::*, px, uniform_list,
};
use gpui_component::{
    ActiveTheme, Sizable,
    input::{DeleteToEndOfLine, Enter, Escape, Input, MoveDown, MoveEnd, MoveHome, MoveUp},
    scroll::Scrollbar,
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;
use std::ops::Range;

const HEIGHT: f32 = 24.;

impl Render for SearchMenu {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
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
            .capture_key_down(cx.listener(|menu, event: &KeyDownEvent, window, cx| {
                let key = &event.keystroke;
                let shortcut = Modifiers {
                    shift: true,
                    ..Modifiers::secondary_key(cx)
                };
                if matches!(menu.results.kind, Kind::Machines)
                    && key.modifiers == shortcut
                    && key.key.eq_ignore_ascii_case("f")
                    && !menu.input.read(cx).is_composing()
                    && let Some(choice) = menu
                        .results
                        .highlighted
                        .and_then(|i| menu.results.choice(i))
                {
                    if !event.is_held {
                        menu.toggle_favorite(&choice.id, cx);
                    }
                    window.prevent_default();
                    cx.stop_propagation();
                }
            }))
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
            .aria_label(choice.label())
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
        if let Some(machine) = &choice.machine {
            item = item.child(
                muted(machine.clone(), cx)
                    .text_size(px(11.))
                    .max_w(px(160.))
                    .truncate(),
            );
        }
        if matches!(self.results.kind, Kind::Machines) {
            let favorite = self.results.favorites.contains(&choice.id);
            item = item
                .aria_value(if favorite { "Favorite" } else { "" })
                .child(self.star(choice, favorite, highlighted, cx));
        }
        if choice.enabled {
            let id = choice.id.clone();
            item = item
                .cursor_pointer()
                .on_hover(cx.listener(move |menu, hovered, _, cx| {
                    let previous = menu.results.highlighted;
                    menu.results.hover(index, *hovered);
                    if previous != menu.results.highlighted {
                        cx.notify();
                    }
                }))
                .on_click(cx.listener(move |menu, _, _, cx| {
                    if menu
                        .results
                        .choice(index)
                        .is_some_and(|choice| choice.id == id)
                    {
                        menu.pick(index, cx);
                    }
                }));
        } else {
            item = item
                .opacity(0.5)
                .child(muted("Offline", cx).text_size(px(11.)));
        }
        Some(item.into_any_element())
    }

    fn star(
        &self,
        choice: &Choice,
        favorite: bool,
        highlighted: bool,
        cx: &Context<Self>,
    ) -> impl IntoElement + use<> {
        let id = choice.id.clone();
        let action = if favorite {
            "Remove from Favorites"
        } else {
            "Add to Favorites"
        };
        let shortcut = if cx.platform_info().is_mac() {
            "⌘⇧F"
        } else {
            "Ctrl+Shift+F"
        };
        let star = if favorite && highlighted {
            IconName::StarOff
        } else {
            IconName::Star
        };
        let color = if favorite {
            cx.theme().primary
        } else {
            cx.theme().muted_foreground
        };
        row()
            .id(format!("favorite-{id}"))
            .role(Role::Button)
            .aria_label(format!("{action}, {}", choice.name))
            .aria_keyshortcuts(shortcut)
            .tooltip(move |w, cx| Tooltip::new(format!("{action} ({shortcut})")).build(w, cx))
            .size(px(22.))
            .flex_shrink_0()
            .justify_center()
            .rounded(px(5.))
            .cursor_pointer()
            .hover(|style| style.bg(cx.theme().foreground.opacity(0.1)))
            .child(icon(star, 13.).text_color(color.opacity(if favorite { 1. } else { 0.55 })))
            .on_click(cx.listener(move |menu, _, _, cx| {
                cx.stop_propagation();
                menu.toggle_favorite(&id, cx);
            }))
    }

    fn graphic(&self, choice: &Choice, cx: &mut App) -> Div {
        if let Some(art) = self.art.get(crate::conversation::split_key(&choice.id).0) {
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
        if self.current()
            && let Some(choice) = self.results.choice(index).filter(|c| c.enabled)
        {
            cx.emit(Picked(Some(choice.id.clone())));
        }
    }
}
