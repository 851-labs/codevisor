mod palette;
mod results;
mod shortcuts;
mod view;

pub(crate) use palette::Palette;
pub(crate) use results::{Choice, Glyph, Section};

use desktop_ui::{column, icon, muted, row};
use gpui::{
    Context, Entity, EventEmitter, Focusable, FontWeight, IntoElement, KeyDownEvent, Render, Role,
    ScrollStrategy, UniformListScrollHandle, Window, div, prelude::*, px, uniform_list,
};
use gpui_component::{
    ActiveTheme, Sizable,
    input::{Input, InputEvent, InputState},
    scroll::Scrollbar,
};
use gpui_kit_assets::IconName;

pub struct Item {
    label: String,
    detail: String,
    search: String,
    icon: Option<IconName>,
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
    pub fn icon(mut self, icon: IconName) -> Self {
        self.icon = Some(icon);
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

pub struct Picker {
    title: &'static str,
    compact: bool,
    input: Entity<InputState>,
    items: Vec<Item>,
    matches: Vec<usize>,
    cursor: usize,
    scroll: UniformListScrollHandle,
}

impl EventEmitter<Pick> for Picker {}

impl Picker {
    pub fn new(
        title: &'static str,
        items: Vec<Item>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let picker = Self::unfocused(title, items, window, cx);
        picker.focus(window, cx);
        picker
    }

    pub fn focus(&self, window: &mut Window, cx: &mut gpui::App) {
        self.input.update(cx, |field, cx| field.focus(window, cx));
    }

    pub fn replace_after(&mut self, keep: usize, items: Vec<Item>, cx: &mut Context<Self>) {
        self.items.truncate(keep);
        self.items.extend(items);
        let query = self.input.read(cx).value().to_lowercase();
        let selected = self
            .matches
            .get(self.cursor)
            .copied()
            .filter(|index| *index < keep);
        self.matches = rank(&self.items, &query);
        self.cursor = selected
            .and_then(|i| self.matches.iter().position(|p| *p == i))
            .unwrap_or_default();
        cx.notify();
    }

    pub fn for_tab(items: Vec<Item>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self {
            compact: true,
            ..Self::unfocused("Search", items, window, cx)
        }
    }

    fn unfocused(
        title: &'static str,
        items: Vec<Item>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let input = cx.new(|cx| InputState::new(window, cx).placeholder(title));
        cx.subscribe(&input, |this, _, event: &InputEvent, cx| match event {
            InputEvent::Change => {
                let query = this.input.read(cx).value().to_lowercase();
                this.matches = rank(&this.items, &query);
                this.select(0);
                cx.notify();
            }
            InputEvent::PressEnter { .. } => this.choose(cx),
            _ => {}
        })
        .detach();
        Self {
            title,
            compact: false,
            input,
            matches: (0..items.len()).collect(),
            items,
            cursor: 0,
            scroll: Default::default(),
        }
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
            "escape" => cx.emit(Pick::Cancel),
            "up" if count > 0 => self.select((self.cursor + count - 1) % count),
            "down" if count > 0 => self.select((self.cursor + 1) % count),
            _ => return,
        }
        cx.stop_propagation();
        window.prevent_default();
        cx.notify();
    }

    fn item(&self, index: usize, focused: bool, cx: &Context<Self>) -> impl IntoElement {
        let key = self.matches[index];
        let item = &self.items[key];
        let active = index == self.cursor;
        row()
            .id(("choice", key))
            .role(Role::Button)
            .aria_label(item.label.clone())
            .cursor_pointer()
            .w_full()
            .h(px(if self.compact { 24. } else { 30. }))
            .px(px(if self.compact { 11. } else { 9. }))
            .gap_2()
            .rounded_md()
            .when(active && !self.compact, |d| d.bg(cx.theme().muted))
            .when(active && self.compact, |d| {
                d.text_color(gpui::white())
                    .bg(cx.theme().primary.opacity(if focused { 1. } else { 0.6 }))
            })
            .when(!active, |d| d.hover(|d| d.bg(cx.theme().accent)))
            .when_some(item.icon, |d, glyph| d.child(icon(glyph, 15.)))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .font_weight(FontWeight::MEDIUM)
                    .child(item.label.clone()),
            )
            .child(muted(item.detail.clone(), cx).text_size(px(11.)).truncate())
            .on_click(cx.listener(move |_, _, _, cx| cx.emit(Pick::Selected(key))))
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
                    .map(|index| this.item(index, focused, cx).into_any_element())
                    .collect()
            }),
        )
        .track_scroll(&self.scroll)
        .size_full();
        column()
            .size_full()
            .p(px(if self.compact { 5. } else { 10. }))
            .gap(px(if self.compact { 4. } else { 8. }))
            .capture_key_down(cx.listener(Self::key))
            .child(
                Input::new(&self.input)
                    .prefix(icon(IconName::Search, 15.))
                    .aria_label(if self.compact {
                        "Search new tab options"
                    } else {
                        self.title
                    })
                    .when(self.compact, |input| {
                        input
                            .small()
                            .focus_bordered(false)
                            .h(px(28.))
                            .rounded_full()
                            .bg(cx.theme().foreground.opacity(0.08))
                    })
                    .cleanable(true),
            )
            .child(
                column()
                    .relative()
                    .min_h_0()
                    .flex_1()
                    .w_full()
                    .when(count > 0, |d| {
                        d.child(choices).child(Scrollbar::vertical(&self.scroll))
                    })
                    .when(count == 0, |d| {
                        d.items_center()
                            .justify_center()
                            .child(muted("No results", cx))
                    }),
            )
    }
}

fn rank(items: &[Item], query: &str) -> Vec<usize> {
    let parts = query.split_whitespace().collect::<Vec<_>>();
    let mut indices = items
        .iter()
        .enumerate()
        .filter(|(_, item)| parts.iter().all(|p| item.search.contains(p)))
        .map(|(index, _)| index)
        .collect::<Vec<_>>();
    if !query.is_empty() {
        indices.sort_by_key(|i| !items[*i].search.starts_with(query));
    }
    indices
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn plain_picker_search_prefers_prefixes_and_includes_aliases() {
        let items = [
            Item::new("Split right", ""),
            Item::new("Right inspector", "").terms("Files"),
        ];
        assert_eq!(rank(&items, "right"), [1, 0]);
        assert_eq!(rank(&items, "i files"), [1]);
    }
}
