use std::collections::HashMap;

use super::{
    Choice, Event,
    choices::{Item, fold},
};
use desktop_machines::ChatMachines;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Target {
    Row(Choice),
    Star(Choice),
    ManageMachines,
    ManageSandboxes,
}

#[derive(Clone, Copy)]
pub(super) enum Move {
    Up,
    Down,
    First,
    Last,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Action {
    Emit(Event),
    Toggle(String),
}

#[derive(Default)]
pub(super) struct Results {
    items: Vec<Item>,
    visible: Vec<usize>,
    query: String,
    pub active: Option<Target>,
    automatic_footer: bool,
    pub loading: bool,
    pub warnings: String,
}

impl Results {
    pub fn refresh(&mut self, mut catalog: ChatMachines, loading: bool, favorites: &[String]) {
        self.loading = loading;
        self.warnings = catalog.warnings.join("\n");
        if loading && !catalog.checks_pending() {
            catalog.reset_profile_checks();
        }
        self.items = Item::catalog(catalog);
        self.favorites(favorites);
    }

    pub fn favorites(&mut self, favorites: &[String]) {
        let ranks: HashMap<_, _> = favorites
            .iter()
            .enumerate()
            .rev()
            .map(|(index, id)| (id.as_str(), index))
            .collect();
        for item in &mut self.items {
            item.rank = ranks.get(item.choice.favorite_id().as_str()).copied();
        }
        self.rebuild();
    }

    pub fn search(&mut self, query: &str) -> bool {
        let query = fold(query.trim());
        if self.query == query {
            return false;
        }
        self.query = query;
        self.active = None;
        self.rebuild();
        true
    }

    fn rebuild(&mut self) {
        let terms: Vec<_> = self.query.split_whitespace().collect();
        self.visible.clear();
        self.visible.extend(
            self.items
                .iter()
                .enumerate()
                .filter(|(_, item)| terms.iter().all(|term| item.search.contains(term)))
                .map(|(i, _)| i),
        );
        self.visible
            .sort_by_key(|&i| self.items[i].rank.unwrap_or(usize::MAX));
        if self.automatic_footer
            || self
                .active
                .as_ref()
                .is_some_and(|target| !self.enabled(target))
        {
            self.active = None;
            self.automatic_footer = false;
        }
        if self.active.is_none() && !self.query.is_empty() {
            self.active = self
                .visible
                .iter()
                .map(|&i| &self.items[i])
                .find(|item| item.enabled())
                .map(|item| Target::Row(item.choice.clone()))
                .or_else(|| (!self.loading).then_some(Target::ManageMachines));
            self.automatic_footer = matches!(self.active, Some(Target::ManageMachines));
        }
    }

    pub fn len(&self) -> usize {
        self.visible.len()
    }

    pub fn total(&self) -> usize {
        self.items.len()
    }

    pub fn item(&self, index: usize) -> Option<&Item> {
        self.items.get(*self.visible.get(index)?)
    }

    pub fn divider_before(&self, index: usize) -> bool {
        let Some(previous) = index.checked_sub(1).and_then(|i| self.item(i)) else {
            return false;
        };
        self.item(index)
            .is_some_and(|item| item.section() != previous.section())
    }

    pub fn divider_count(&self) -> usize {
        [Section::Favorites, Section::Machines, Section::Sandboxes]
            .into_iter()
            .filter(|section| self.items.iter().any(|item| item.section() == *section))
            .count()
            .saturating_sub(1)
    }

    pub fn active_index(&self) -> Option<usize> {
        self.position(self.active.as_ref()?.choice()?)
    }

    pub fn position(&self, choice: &Choice) -> Option<usize> {
        self.visible
            .iter()
            .position(|&i| &self.items[i].choice == choice)
    }

    pub fn hover(&mut self, target: Target, inside: bool) {
        if inside && self.enabled(&target) {
            self.automatic_footer = false;
            self.active = Some(target);
        } else if self.query.is_empty() && self.active.as_ref() == Some(&target) {
            self.active = None;
        }
    }

    pub fn navigate(&mut self, movement: Move) {
        let count = self.len();
        let mut positions = self
            .visible
            .iter()
            .enumerate()
            .filter_map(|(index, &i)| self.items[i].enabled().then_some(index))
            .chain([count, count + 1]);
        let current = match self.active {
            Some(Target::ManageMachines) => Some(count),
            Some(Target::ManageSandboxes) => Some(count + 1),
            _ => self.active_index(),
        };
        let next = match movement {
            Move::First => positions.next(),
            Move::Last => positions.next_back(),
            Move::Up => positions.rfind(|&i| current.is_none_or(|n| i < n)),
            Move::Down => positions.find(|&i| current.is_none_or(|n| i > n)),
        };
        if let Some(index) = next.or(current) {
            self.automatic_footer = false;
            self.active = Some(if let Some(item) = self.item(index) {
                Target::Row(item.choice.clone())
            } else if index == count {
                Target::ManageMachines
            } else {
                Target::ManageSandboxes
            });
        }
    }

    pub fn tab(&mut self, reverse: bool) {
        match (&self.active, reverse) {
            (Some(Target::Row(choice)), false) => self.active = Some(Target::Star(choice.clone())),
            (Some(Target::Star(choice)), true) => self.active = Some(Target::Row(choice.clone())),
            _ => self.navigate(if reverse { Move::Up } else { Move::Down }),
        }
    }

    pub fn action(&self, target: &Target) -> Option<Action> {
        if !self.enabled(target) {
            return None;
        }
        Some(match target {
            Target::Star(choice) => Action::Toggle(choice.favorite_id()),
            Target::Row(choice) => Action::Emit(Event::Choose(choice.clone())),
            Target::ManageMachines => Action::Emit(Event::ManageMachines),
            Target::ManageSandboxes => Action::Emit(Event::ManageSandboxes),
        })
    }

    fn enabled(&self, target: &Target) -> bool {
        target.choice().is_none_or(|choice| {
            self.visible.iter().any(|&i| {
                let item = &self.items[i];
                item.choice == *choice && item.enabled()
            })
        })
    }
}

impl Target {
    pub fn choice(&self) -> Option<&Choice> {
        match self {
            Self::Row(choice) | Self::Star(choice) => Some(choice),
            Self::ManageMachines | Self::ManageSandboxes => None,
        }
    }
}

#[derive(PartialEq, Eq)]
enum Section {
    Favorites,
    Machines,
    Sandboxes,
}

impl Item {
    fn section(&self) -> Section {
        if self.rank.is_some() {
            return Section::Favorites;
        }
        match self.choice {
            Choice::Machine(_) => Section::Machines,
            Choice::Sandbox(_) => Section::Sandboxes,
        }
    }
}
