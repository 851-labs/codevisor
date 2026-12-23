mod view;

use crate::{art::Artwork, mascot::Mascot};
use gpui::{
    App, Context, Entity, EventEmitter, Focusable, Global, KeyBinding, ScrollStrategy,
    UniformListScrollHandle, Window, prelude::*,
};
use gpui_component::{
    button::Button,
    input::{InputEvent, InputState, MoveDown, MoveUp},
    popover::Popover,
};
use gpui_kit_assets::IconName;
use icu_normalizer::{DecomposingNormalizer, properties::CanonicalCombiningClassMapBorrowed};

pub(crate) struct SearchMenu {
    input: Entity<InputState>,
    results: Results,
    scroll: UniformListScrollHandle,
    focus_on_mount: bool,
    art: Option<Artwork>,
}

#[derive(Clone, Copy)]
pub(crate) enum Kind {
    Bots,
    Machines,
}

#[derive(PartialEq)]
pub(crate) struct Choice {
    pub id: String,
    pub name: String,
    pub icon: IconName,
    pub mascot: Option<Mascot>,
    pub checked: bool,
    pub enabled: bool,
}

pub(crate) struct Picked(pub Option<String>);
impl EventEmitter<Picked> for SearchMenu {}

const KEY_CONTEXT: &str = "BotSearchMenu";
struct Bindings;
impl Global for Bindings {}

impl SearchMenu {
    pub fn new(
        kind: Kind,
        choices: Vec<Choice>,
        art: Option<&Artwork>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        // These must win over the desktop's Ctrl+N and Ctrl+K while typing here.
        if !cx.has_global::<Bindings>() {
            cx.bind_keys([
                KeyBinding::new("ctrl-j", MoveDown, Some(KEY_CONTEXT)),
                KeyBinding::new("ctrl-n", MoveDown, Some(KEY_CONTEXT)),
                KeyBinding::new("ctrl-k", MoveUp, Some(KEY_CONTEXT)),
                KeyBinding::new("ctrl-p", MoveUp, Some(KEY_CONTEXT)),
            ]);
            cx.set_global(Bindings);
        }
        let input = cx.new(|cx| InputState::new(window, cx).placeholder(kind.prompt()));
        cx.subscribe(&input, |menu, input, event, cx| {
            if matches!(event, InputEvent::Change) && menu.results.filter(&input.read(cx).value()) {
                menu.scroll.scroll_to_item(0, ScrollStrategy::Top);
                cx.notify();
            }
        })
        .detach();
        Self {
            input,
            results: Results::new(kind, choices),
            scroll: UniformListScrollHandle::default(),
            focus_on_mount: true,
            art: art.map(|art| art.watch(cx)),
        }
    }

    pub fn replace(&mut self, choices: Vec<Choice>, cx: &mut Context<Self>) {
        if self.results.choices == choices {
            return;
        }
        self.results.replace(choices);
        if let Some(i) = self.results.highlighted {
            self.scroll.scroll_to_item(i, ScrollStrategy::Nearest);
        }
        cx.notify();
    }

    pub fn popup(
        id: &'static str,
        trigger: Button,
        active: Option<&Entity<Self>>,
        cx: &App,
    ) -> Popover {
        Popover::new(id)
            .p(gpui::px(5.))
            .pb(gpui::px(4.))
            .rounded(gpui::px(14.))
            .anchor(gpui::Anchor::TopRight)
            .trigger(trigger)
            .open(active.is_some())
            .when_some(active, |popup, view| {
                popup
                    .track_focus(&view.read(cx).input.focus_handle(cx))
                    .child(view.clone())
            })
    }
}

impl Kind {
    fn prompt(self) -> &'static str {
        match self {
            Self::Bots => "Go to Bot",
            Self::Machines => "Search machines",
        }
    }

    fn empty(self) -> &'static str {
        match self {
            Self::Bots => "No matching bots",
            Self::Machines => "No matching machines",
        }
    }
}

struct Results {
    choices: Vec<Choice>,
    terms: Vec<String>,
    rows: Vec<usize>,
    highlighted: Option<usize>,
    kind: Kind,
    query: String,
}

#[derive(Debug, Eq, PartialEq)]
enum Movement {
    First,
    Up,
    Down,
    Last,
}

impl Results {
    fn new(kind: Kind, choices: Vec<Choice>) -> Self {
        let terms = choices.iter().map(|choice| fold(&choice.name)).collect();
        let mut results = Self {
            choices,
            terms,
            rows: Vec::new(),
            highlighted: None,
            kind,
            query: String::new(),
        };
        results.rebuild();
        results
    }

    fn filter(&mut self, query: &str) -> bool {
        let query = query.trim();
        if self.query == query {
            return false;
        }
        self.query = query.to_owned();
        self.rebuild();
        true
    }

    fn replace(&mut self, choices: Vec<Choice>) {
        let selected = self
            .highlighted
            .and_then(|i| self.choice(i))
            .map(|choice| choice.id.clone());
        self.terms = choices.iter().map(|choice| fold(&choice.name)).collect();
        self.choices = choices;
        self.rebuild();
        if let Some(id) = selected
            && let Some(row) = self.rows.iter().position(|&i| {
                let c = &self.choices[i];
                c.enabled && c.id == id
            })
        {
            self.highlighted = Some(row);
        }
    }

    fn auto_highlight(&self) -> bool {
        matches!(self.kind, Kind::Bots) || !self.query.is_empty()
    }

    fn hover(&mut self, row: usize, entered: bool) {
        if entered && self.enabled(row) {
            self.highlighted = Some(row);
        } else if !entered && self.highlighted == Some(row) && !self.auto_highlight() {
            self.highlighted = None;
        }
    }

    fn rebuild(&mut self) {
        let query = fold(&self.query);
        let all =
            query.is_empty() || matches!(self.kind, Kind::Bots) && "go to bot".contains(&query);
        self.rows.clear();
        self.rows.extend(
            self.terms
                .iter()
                .enumerate()
                .filter(|(_, term)| all || term.contains(&query))
                .map(|(i, _)| i),
        );
        self.highlighted = None;
        if self.auto_highlight() {
            self.navigate(Movement::First);
        }
    }

    fn choice(&self, row: usize) -> Option<&Choice> {
        self.choices.get(*self.rows.get(row)?)
    }

    fn enabled(&self, row: usize) -> bool {
        self.choice(row).is_some_and(|c| c.enabled)
    }

    fn navigate(&mut self, movement: Movement) {
        let count = self.rows.len();
        let next = match movement {
            Movement::First => (0..count).find(|&i| self.enabled(i)),
            Movement::Last => (0..count).rfind(|&i| self.enabled(i)),
            Movement::Up => (0..self.highlighted.unwrap_or(count)).rfind(|&i| self.enabled(i)),
            Movement::Down => {
                (self.highlighted.map_or(0, |i| i + 1)..count).find(|&i| self.enabled(i))
            }
        };
        if let Some(row) = next {
            self.highlighted = Some(row);
        }
    }
}

fn fold(text: &str) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    let classes = CanonicalCombiningClassMapBorrowed::new();
    DecomposingNormalizer::new_nfd()
        .normalize_iter(text.chars())
        .filter(|&c| classes.get_u8(c) == 0)
        .flat_map(char::to_lowercase)
        .collect()
}

#[cfg(test)]
mod tests;
