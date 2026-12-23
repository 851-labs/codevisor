mod keys;
pub(crate) use keys::{Command, MenuHost, bindings, install};

use gpui::{ListAlignment, ListState, px};
use icu_normalizer::DecomposingNormalizer;
use icu_properties::{CodePointSetData, props::Diacritic};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Move {
    Up,
    Down,
    First,
    Last,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Target {
    Row(usize),
    Footer,
}

pub(crate) struct Matches {
    keys: Vec<String>,
    visible: Vec<usize>,
    current: Option<usize>,
    footer: bool,
    query: String,
    pub scroll: ListState,
}

impl Default for Matches {
    fn default() -> Self {
        Self::new([], "")
    }
}

impl Matches {
    pub fn new(keys: impl IntoIterator<Item = String>, query: &str) -> Self {
        let mut result = Self {
            keys: keys.into_iter().map(|s| fold(&s)).collect(),
            visible: Vec::new(),
            current: None,
            footer: false,
            query: String::new(),
            scroll: ListState::new(0, ListAlignment::Top, px(48.)),
        };
        result.filter(query);
        result
    }

    pub fn with_footer(mut self) -> Self {
        self.set_footer(true);
        self
    }

    pub fn set_footer(&mut self, enabled: bool) {
        self.footer = enabled;
        if !enabled && self.current == Some(self.len()) {
            self.current = None;
        }
        if enabled && self.visible.is_empty() && !self.query.is_empty() {
            self.current = Some(0);
        }
    }

    pub fn filter(&mut self, query: &str) {
        let trimmed = query.trim();
        let query = fold(trimmed);
        let terms: Vec<_> = query.split_whitespace().collect();
        self.visible.clear();
        self.visible.extend(
            self.keys
                .iter()
                .enumerate()
                .filter(|(_, key)| terms.iter().all(|term| key.contains(term)))
                .map(|(index, _)| index),
        );
        if self.query == trimmed && self.scroll.item_count() == self.visible.len() {
            return;
        }
        trimmed.clone_into(&mut self.query);
        self.current = (!trimmed.is_empty() && self.count() > 0).then_some(0);
        self.scroll
            .reset_with_uniform_height(self.visible.len(), px(24.));
    }

    pub fn highlight(&mut self, target: Target) {
        if let Some(index) = self.position(target) {
            self.select(index);
        }
    }

    pub fn hover(&mut self, target: Target, inside: bool) {
        if inside {
            self.current = self.position(target);
        } else if self.query.is_empty() && self.target() == Some(target) {
            self.current = None;
        }
    }

    pub fn len(&self) -> usize {
        self.visible.len()
    }

    pub fn row(&self, index: usize) -> Option<usize> {
        self.visible.get(index).copied()
    }

    pub fn active(&self) -> Option<usize> {
        self.row(self.current?)
    }

    pub fn target(&self) -> Option<Target> {
        let index = self.current?;
        if self.footer && index == self.len() {
            return Some(Target::Footer);
        }
        self.row(index).map(Target::Row)
    }

    pub fn navigate(&mut self, movement: Move) {
        let Some(last) = self.count().checked_sub(1) else {
            return;
        };
        let index = match movement {
            Move::First => 0,
            Move::Last => last,
            Move::Up => self.current.map_or(last, |i| i.saturating_sub(1)),
            Move::Down => self.current.map_or(0, |i| (i + 1).min(last)),
        };
        self.select(index);
    }

    fn count(&self) -> usize {
        self.len() + usize::from(self.footer)
    }

    fn position(&self, target: Target) -> Option<usize> {
        match target {
            Target::Row(value) => self.visible.iter().position(|row| *row == value),
            Target::Footer => self.footer.then_some(self.len()),
        }
    }

    fn select(&mut self, index: usize) {
        self.current = Some(index);
        if index < self.len() {
            self.scroll.scroll_to_reveal_item(index);
        }
    }
}

fn fold(text: &str) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    let diacritics = CodePointSetData::new::<Diacritic>();
    DecomposingNormalizer::new_nfd()
        .normalize_iter(text.chars())
        .filter(|c| c.is_ascii() || !diacritics.contains(*c))
        .flat_map(char::to_lowercase)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_menu_waits_for_an_explicit_choice_and_never_wraps_at_the_edges() {
        let mut menu = Matches::new(["No project", "Café", "Tools"].map(String::from), "");
        assert_eq!(menu.active(), None);
        menu.navigate(Move::Up);
        assert_eq!(menu.active(), Some(2));
        menu.navigate(Move::Down);
        assert_eq!(menu.active(), Some(2));
        menu.filter(" cafe ");
        assert_eq!(menu.active(), Some(1));
        menu.filter("");
        assert_eq!(menu.active(), None);
        menu.navigate(Move::Down);
        menu.navigate(Move::Up);
        assert_eq!(menu.active(), Some(0));
    }

    #[test]
    fn filtered_keyboard_selection_resolves_to_the_matching_source_row() {
        let mut choices = Matches::new(
            ["No project", "Web /src", "Web /work", "API /work"].map(String::from),
            "",
        );
        choices.filter("WORK");
        choices.navigate(Move::Last);
        assert_eq!(choices.active(), Some(3));
        choices.navigate(Move::Up);
        assert_eq!(choices.active(), Some(2));
        choices.filter("api src");
        choices.navigate(Move::Up);
        assert_eq!(choices.active(), None);
        choices.filter("Web  WORK");
        assert_eq!(choices.active(), Some(2));
    }

    #[test]
    fn pinned_actions_follow_filtered_choices_even_when_no_results_remain() {
        let mut menu = Matches::new(["Café", "API"].map(String::from), "Cafe\u{301}").with_footer();
        assert_eq!(menu.target(), Some(Target::Row(0)));
        menu.navigate(Move::Down);
        assert_eq!(menu.target(), Some(Target::Footer));
        assert_eq!(menu.active(), None);
        menu.navigate(Move::First);
        assert_eq!(menu.target(), Some(Target::Row(0)));
        menu.filter("none");
        assert_eq!(menu.len(), 0);
        assert_eq!(menu.target(), Some(Target::Footer));
        menu.filter(" ");
        assert_eq!(menu.target(), None);
        menu.navigate(Move::Up);
        assert_eq!(menu.target(), Some(Target::Footer));
    }

    #[test]
    fn leaving_a_hovered_choice_keeps_search_highlights_only() {
        let mut menu = Matches::new(["one", "two"].map(String::from), "");
        let second = Target::Row(1);
        menu.hover(second, true);
        menu.hover(second, false);
        assert_eq!(menu.active(), None);
        menu.filter("o");
        menu.hover(second, true);
        menu.hover(second, false);
        menu.filter("o ");
        assert_eq!(menu.active(), Some(1));
    }
}
