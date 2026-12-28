use crate::{Activate, column, muted, row, system_icon};
use gpui::{
    AnyElement, Context, Entity, EventEmitter, Focusable, FontWeight, IntoElement, KeyDownEvent,
    Render, Role, ScrollStrategy, Subscription, UniformListScrollHandle, Window, div, prelude::*,
    px, uniform_list,
};
use gpui_component::{
    ActiveTheme, Icon, IconName, Sizable,
    input::{Input, InputEvent, InputState},
    scroll::Scrollbar,
};
mod search;
pub use search::search_key;
mod status;
pub use status::{announce, result_count};
mod inline;
pub use inline::{highlight, inline_search};
mod popover;
pub use popover::{PopupPicker, anchored};
mod movement;
pub use movement::Movement;
mod trigger;
pub use trigger::PickerTrigger;

pub fn menu_label(cx: &gpui::App) -> gpui::Hsla {
    crate::material::label(cx).opacity(if cx.theme().is_dark() { 0.9 } else { 0.7 })
}

pub fn group_label(cx: &gpui::App) -> gpui::Hsla {
    if cx.theme().is_dark() {
        gpui::rgb(0xb9bbc9).into()
    } else {
        crate::material::label(cx).opacity(0.5)
    }
}

fn search_input(input: &Entity<InputState>, label: &'static str, tint: gpui::Hsla) -> Input {
    Input::new(input)
        .prefix(
            system_icon("magnifyingglass", IconName::Search, 16)
                .points(13)
                .natural_size()
                .color(tint),
        )
        .aria_label(label)
        .small()
        .bordered(false)
        .focus_bordered(false)
        .flex_none()
        .pl(px(6.))
        .gap(px(9.))
        .pt(px(0.))
        .pb(px(2.))
        .text_size(px(13.))
        .min_h(px(28.))
        .max_h(px(28.))
        .rounded_full()
        .border(px(0.5))
        .cleanable(true)
}

pub fn search_field(input: &Entity<InputState>, label: &'static str, cx: &gpui::App) -> Input {
    search_input(input, label, crate::material::label(cx).opacity(0.6))
        .border_color(cx.theme().border.opacity(0.55))
        .bg(cx
            .theme()
            .foreground
            .opacity(if cx.theme().is_dark() { 0.13 } else { 0.15 }))
}

pub fn picker_search(input: &Entity<InputState>, label: &'static str, cx: &gpui::App) -> Input {
    if cx.theme().is_dark() {
        search_input(input, label, gpui::rgb(0xd3d5e2).into())
            .border_color(gpui::white().opacity(0.075))
            .bg(gpui::white().opacity(0.158))
    } else {
        search_field(input, label, cx)
    }
}

pub fn picker_separator(cx: &gpui::App) -> gpui::Hsla {
    cx.theme()
        .foreground
        .opacity(if cx.theme().is_dark() { 0.2 } else { 0.12 })
}

pub struct Item {
    label: String,
    detail: String,
    search: String,
    icon: Option<Box<dyn Fn(f32) -> AnyElement>>,
}

impl Item {
    pub fn new(label: impl Into<String>, detail: impl Into<String>) -> Self {
        let label = label.into();
        let detail = detail.into();
        let search = format!("{label} {detail}").to_lowercase();
        Self {
            label,
            detail,
            search,
            icon: None,
        }
    }
    pub fn icon(self, glyph: impl Into<Icon>) -> Self {
        let glyph = Icon::new(glyph);
        self.artwork(move |size| glyph.clone().size(px(size)).into_any_element())
    }

    pub fn artwork(mut self, render: impl Fn(f32) -> AnyElement + 'static) -> Self {
        self.icon = Some(Box::new(render));
        self
    }
    pub fn terms(mut self, words: &str) -> Self {
        self.search.push(' ');
        self.search.push_str(&words.to_lowercase());
        self
    }
}

pub enum Pick {
    Selected(usize),
    Cancel,
}

pub struct Labels {
    pub prompt: &'static str,
    pub search: &'static str,
    pub empty: &'static str,
}

pub struct Picker {
    labels: Labels,
    input: Entity<InputState>,
    items: Vec<Item>,
    matches: Vec<usize>,
    query: gpui::SharedString,
    cursor: usize,
    revision: u64,
    scroll: UniformListScrollHandle,
    inline_keys: Option<Subscription>,
    parked: gpui::Point<gpui::Pixels>,
}

impl EventEmitter<Pick> for Picker {}

impl Focusable for Picker {
    fn focus_handle(&self, cx: &gpui::App) -> gpui::FocusHandle {
        self.input.focus_handle(cx)
    }
}

impl Picker {
    pub fn focus(&self, window: &mut Window, cx: &mut gpui::App) {
        self.input.update(cx, |field, cx| field.focus(window, cx));
    }

    pub fn replace_after(
        &mut self,
        keep: usize,
        items: Vec<Item>,
        remap_tail: impl FnOnce(usize) -> Option<usize>,
        cx: &mut Context<Self>,
    ) {
        let selected = self.matches.get(self.cursor).and_then(|&index| {
            if index < keep {
                Some(index)
            } else {
                remap_tail(index - keep).map(|next| keep + next)
            }
        });
        self.revision = self.revision.wrapping_add(1);
        self.items.truncate(keep);
        self.items.extend(items);
        let query = self.input.read(cx).value();
        self.matches = rank(&self.items, &query);
        let cursor = selected
            .and_then(|i| self.matches.iter().position(|p| *p == i))
            .unwrap_or_default();
        self.select(cursor);
        cx.notify();
    }

    pub fn set_items(
        &mut self,
        items: Vec<Item>,
        selected: Option<usize>,
        empty: &'static str,
        cx: &mut Context<Self>,
    ) {
        self.revision = self.revision.wrapping_add(1);
        self.items = items;
        self.labels.empty = empty;
        let query = self.input.read(cx).value();
        self.matches = rank(&self.items, &query);
        let cursor = selected
            .filter(|i| query.trim().is_empty() && *i < self.items.len())
            .unwrap_or_default();
        self.select(cursor);
        cx.notify();
    }

    pub fn new(
        items: Vec<Item>,
        labels: Labels,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let input = cx.new(|cx| InputState::new(window, cx).placeholder(labels.prompt));
        cx.subscribe(&input, |this, _, event: &InputEvent, cx| match event {
            InputEvent::Change => {
                let query = this.input.read(cx).value();
                if this.query == query {
                    return;
                }
                this.query = query.clone();
                this.revision = this.revision.wrapping_add(1);
                this.matches = rank(&this.items, &query);
                this.select(0);
                cx.notify();
            }
            InputEvent::PressEnter { .. } if !this.input.read(cx).is_composing() => this.choose(cx),
            _ => {}
        })
        .detach();
        Self {
            input,
            labels,
            matches: (0..items.len()).collect(),
            items,
            cursor: 0,
            query: Default::default(),
            revision: 0,
            scroll: Default::default(),
            inline_keys: None,
            parked: window.mouse_position(),
        }
    }

    pub fn with_inline_navigation(mut self, cx: &mut Context<Self>) -> Self {
        self.inline_keys = Some(Movement::listen(&self.input, cx, Self::navigate));
        self
    }

    fn navigate(
        &mut self,
        movement: Movement,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        self.parked = window.mouse_position();
        let next = movement.cycle(self.cursor, self.matches.len());
        if next != self.cursor {
            self.select(next);
            cx.notify();
        }
        true
    }

    fn select(&mut self, index: usize) {
        self.cursor = index;
        self.scroll.scroll_to_item(index, ScrollStrategy::Center);
    }

    fn choose(&self, cx: &mut Context<Self>) {
        if let Some(index) = self.matches.get(self.cursor) {
            cx.emit(Pick::Selected(*index));
        }
    }

    fn key(&mut self, key: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let count = self.matches.len();
        if self.input.read(cx).is_composing() {
            return;
        }
        match key.keystroke.key.as_str() {
            "escape" if self.inline_keys.is_some() => {
                if !self.input.read(cx).value().is_empty() {
                    self.input
                        .update(cx, |input, cx| input.set_value("", window, cx));
                    self.query = Default::default();
                    self.revision = self.revision.wrapping_add(1);
                    self.matches = (0..self.items.len()).collect();
                    self.select(0);
                }
            }
            "escape" => cx.emit(Pick::Cancel),
            "up" if self.inline_keys.is_none() && count > 0 => {
                self.select(Movement::Up.cycle(self.cursor, count))
            }
            "down" if self.inline_keys.is_none() && count > 0 => {
                self.select(Movement::Down.cycle(self.cursor, count))
            }
            _ => return,
        }
        cx.stop_propagation();
        window.prevent_default();
        cx.notify();
    }

    fn item(&self, index: usize, focused: bool, cx: &Context<Self>) -> impl IntoElement {
        let key = self.matches[index];
        let item = &self.items[key];
        let revision = self.revision;
        let active = index == self.cursor;
        row()
            .id(("choice", key))
            .role(Role::Button)
            .aria_label(item.label.clone())
            .aria_description(item.detail.clone())
            .aria_selected(active)
            .cursor_pointer()
            .w_full()
            .h(px(24.))
            .px(px(11.))
            .gap_2()
            .rounded_md()
            .when(active, |d| {
                d.text_color(gpui::white())
                    .bg(cx.theme().primary.opacity(if focused { 1. } else { 0.6 }))
            })
            .when(!active, |d| d.hover(|d| d.bg(cx.theme().accent)))
            .when_some(item.icon.as_ref(), |d, glyph| d.child(glyph(15.)))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .font_weight(FontWeight::MEDIUM)
                    .child(item.label.clone()),
            )
            .when(!item.detail.is_empty(), |d| {
                d.child(
                    div()
                        .min_w_0()
                        .max_w(gpui::relative(0.44))
                        .truncate()
                        .text_size(px(11.))
                        .when(!active, |d| d.text_color(cx.theme().muted_foreground))
                        .child(item.detail.clone()),
                )
            })
            .on_activate(cx.listener(move |this, _, _, cx| {
                if this.revision == revision && this.matches.get(index) == Some(&key) {
                    cx.emit(Pick::Selected(key));
                }
            }))
    }
}

impl Render for Picker {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let count = self.matches.len();
        let choices = uniform_list(
            "picker",
            count,
            cx.processor(|this, range: std::ops::Range<usize>, window, cx| {
                let focused = this.input.read(cx).focus_handle(cx).is_focused(window);
                range
                    .map(|index| {
                        if this.inline_keys.is_some() {
                            this.inline_row(index, cx).into_any_element()
                        } else {
                            this.item(index, focused, cx).into_any_element()
                        }
                    })
                    .collect()
            }),
        )
        .track_scroll(&self.scroll)
        .size_full();
        let inline = self.inline_keys.is_some();
        let search = if inline {
            inline_search(&self.input, self.labels.search, cx)
        } else {
            search_field(&self.input, self.labels.search, cx)
        };
        column()
            .size_full()
            .pt(px(5.))
            .px(px(5.))
            .pb(px(if inline { 4. } else { 5. }))
            .gap(px(4.))
            .capture_key_down(cx.listener(Self::key))
            .child(search)
            .child(
                column()
                    .id("choice-results")
                    .relative()
                    .min_h_0()
                    .flex_1()
                    .w_full()
                    .when(inline, |d| {
                        d.role(Role::ListBox).aria_label("New tab options")
                    })
                    .when(count > 0, |d| {
                        d.child(choices).child(Scrollbar::vertical(&self.scroll))
                    })
                    .when(count == 0, |d| {
                        d.items_center()
                            .justify_center()
                            .child(muted(self.labels.empty, cx))
                    }),
            )
    }
}

fn rank(items: &[Item], query: &str) -> Vec<usize> {
    let query = query.trim();
    let folded = query.to_lowercase();
    let parts = folded.split_whitespace().collect::<Vec<_>>();
    let mut indices = items
        .iter()
        .enumerate()
        .filter(|(_, item)| parts.iter().all(|p| item.search.contains(p)))
        .map(|(index, _)| index)
        .collect::<Vec<_>>();
    if !query.is_empty() {
        indices.sort_by_key(|i| {
            let item = &items[*i];
            if item.label == query {
                0
            } else if item.label.eq_ignore_ascii_case(query) {
                1
            } else if item.search.starts_with(&folded) {
                2
            } else {
                3
            }
        });
    }
    indices
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn branch_picker_prefers_the_exact_spelling_over_case_variants_and_prefixes() {
        let items = [
            Item::new("feature-new", ""),
            Item::new("Feature", "Remote"),
            Item::new("feature", "Local"),
            Item::new("old-feature", ""),
        ];
        assert_eq!(rank(&items, "feature"), [2, 1, 0, 3]);
        assert_eq!(rank(&items, " Feature "), [1, 2, 0, 3]);
    }

    #[test]
    fn plain_picker_search_prefers_prefixes_and_includes_aliases() {
        let items = [
            Item::new("Split right", ""),
            Item::new("Right inspector", "").terms("Files"),
        ];
        assert_eq!(rank(&items, "right"), [1, 0]);
        assert_eq!(rank(&items, "i files"), [1]);
    }

    #[test]
    fn search_whitespace_does_not_change_the_first_prefix_match() {
        let items = [
            Item::new("Hosted Anthropic", ""),
            Item::new("Anthropic", "Signed In").terms("vendor-1"),
        ];
        assert_eq!(rank(&items, "  anthropic  "), [1, 0]);
        assert_eq!(rank(&items, "vendor-1 signed"), [1]);
        assert!(rank(&items, "missing").is_empty());
        assert_eq!(rank(&items, "  "), [0, 1]);
    }
}
