use desktop_ui::{column, icon, muted, row};
use gpui::{
    App, Div, ElementId, Entity, FontWeight, Pixels, Role, ScrollStrategy, Stateful,
    UniformListScrollHandle, Window, div, prelude::*, px,
};
use gpui_component::{
    ActiveTheme as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    input::{Input, InputState},
    spinner::Spinner,
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;

pub(crate) fn sheet() -> Div {
    column()
        .size_full()
        .min_h_0()
        .min_w_0()
        .gap(px(12.))
        .p(px(20.))
}

pub(crate) fn heading(title: impl Into<gpui::SharedString>) -> Div {
    div()
        .text_size(px(14.))
        .font_weight(FontWeight::SEMIBOLD)
        .child(title.into())
}

pub(crate) fn caption(text: impl Into<gpui::SharedString>, cx: &App) -> Div {
    muted(text, cx).text_size(px(12.)).line_height(px(16.))
}

pub(crate) fn card(cx: &App) -> Div {
    column()
        .w_full()
        .rounded(px(10.))
        .border_1()
        .border_color(cx.theme().border)
        .bg(cx.theme().background)
        .overflow_hidden()
}

pub(crate) fn button(id: &'static str, label: &'static str) -> Button {
    Button::new(id).small().label(label).rounded(px(6.))
}

pub(crate) fn tool(id: &'static str, image: IconName, label: &'static str) -> Button {
    Button::new(id)
        .small()
        .ghost()
        .icon(icon(image, 15.))
        .tooltip(label)
        .accessibility_label(label)
}

pub(crate) fn spinner(label: &'static str, cx: &App) -> Div {
    row()
        .gap(px(7.))
        .justify_center()
        .child(Spinner::new().small())
        .child(caption(label, cx))
}

pub(crate) fn error(message: &str, cx: &App) -> Div {
    row()
        .gap(px(6.))
        .text_color(cx.theme().danger)
        .text_size(px(12.))
        .child(icon(IconName::TriangleAlert, 14.))
        .child(
            div()
                .min_w_0()
                .flex_1()
                .id("project-error")
                .role(Role::Alert)
                .max_h(px(64.))
                .overflow_y_scroll()
                .line_height(px(16.))
                .child(message.to_owned()),
        )
}

pub(crate) fn field(
    placeholder: &'static str,
    window: &mut Window,
    cx: &mut App,
) -> Entity<InputState> {
    cx.new(|cx| InputState::new(window, cx).placeholder(placeholder))
}

pub(crate) fn search(input: &Entity<InputState>, cx: &App) -> Input {
    Input::new(input)
        .small()
        .cleanable(true)
        .prefix(icon(IconName::Search, 14.).text_color(cx.theme().muted_foreground))
}

pub(crate) fn focus(input: &Entity<InputState>, window: &mut Window, cx: &mut App) {
    input.update(cx, |input, cx| input.focus(window, cx));
}

pub(crate) fn option_row(
    id: impl Into<ElementId>,
    height: Pixels,
    label: String,
    active: bool,
    cx: &App,
) -> Stateful<Div> {
    row()
        .id(id)
        .w_full()
        .h(height)
        .min_w_0()
        .px(px(8.))
        .gap(px(7.))
        .role(Role::ListBoxOption)
        .aria_label(label.clone())
        .aria_selected(active)
        .tooltip(move |window, cx| Tooltip::new(label.clone()).build(window, cx))
        .rounded(px(5.))
        .cursor_pointer()
        .when(active, |item| item.bg(cx.theme().list_active))
        .when(!active, |item| {
            item.hover(|style| style.bg(cx.theme().list_hover))
        })
}

/// Rows stay in server order. A query changes their visible indices, never the
/// identity passed to the click/keyboard handlers.
#[derive(Default)]
pub(crate) struct Matches {
    keys: Vec<String>,
    visible: Vec<usize>,
    current: usize,
    pub scroll: UniformListScrollHandle,
}

impl Matches {
    pub fn new(keys: impl IntoIterator<Item = String>, query: &str) -> Self {
        let mut result = Self {
            keys: keys.into_iter().map(|s| s.to_lowercase()).collect(),
            ..Self::default()
        };
        result.filter(query);
        result
    }

    pub fn filter(&mut self, query: &str) {
        let query = query.trim().to_lowercase();
        self.visible.clear();
        self.visible.extend(
            self.keys
                .iter()
                .enumerate()
                .filter(|(_, key)| query.split_whitespace().all(|term| key.contains(term)))
                .map(|(index, _)| index),
        );
        self.current = 0;
        if !self.visible.is_empty() {
            self.scroll.scroll_to_item(0, ScrollStrategy::Top);
        }
    }

    pub fn highlight(&mut self, value: usize) {
        if let Some(index) = self.visible.iter().position(|row| *row == value) {
            self.current = index;
            self.scroll.scroll_to_item(index, ScrollStrategy::Nearest);
        }
    }

    pub fn len(&self) -> usize {
        self.visible.len()
    }

    pub fn row(&self, index: usize) -> Option<usize> {
        self.visible.get(index).copied()
    }

    pub fn active(&self) -> Option<usize> {
        self.row(self.current)
    }

    pub fn navigate(&mut self, down: bool) {
        let n = self.visible.len();
        if n == 0 {
            return;
        }
        self.current = (self.current + if down { 1 } else { n - 1 }) % n;
        self.scroll
            .scroll_to_item(self.current, ScrollStrategy::Nearest);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filtered_keyboard_selection_resolves_to_the_matching_source_row() {
        let mut choices = Matches::new(
            ["No project", "Web /src", "Web /work", "API /work"].map(String::from),
            "",
        );
        choices.filter("WORK");
        choices.navigate(false);
        assert_eq!(choices.active(), Some(3));
        choices.navigate(true);
        assert_eq!(choices.active(), Some(2));
        choices.filter("api src");
        choices.navigate(false);
        assert_eq!(choices.active(), None);
        choices.filter("Web  WORK");
        assert_eq!(choices.active(), Some(2));
    }
}
