use std::collections::HashMap;

use icu_normalizer::DecomposingNormalizer;
use icu_properties::{CodePointSetData, props::Diacritic};

use crate::navigation::{Cursor, Move, Navigation};

use super::{
    PickerEvent, PickerKind, PickerMenu,
    choices::Row,
    preferences::{ModelKey, Saved},
};

#[derive(Clone, Copy)]
pub(super) struct Item {
    pub index: usize,
    pub favorite: bool,
    recent: bool,
}

pub(super) struct Results {
    pub menu: PickerMenu,
    ordered: Vec<Item>,
    pub visible: Vec<Item>,
    pub full_heading_count: usize,
    pub full_divider_count: usize,
    query: String,
    cursor: Cursor,
    pub star_focused: bool,
}

impl Results {
    pub fn new(menu: PickerMenu, prefs: &Saved) -> Self {
        let mut results = Self {
            menu,
            ordered: Vec::new(),
            visible: Vec::new(),
            full_heading_count: 0,
            full_divider_count: 0,
            query: String::new(),
            cursor: Cursor::default(),
            star_focused: false,
        };
        results.refresh(None, prefs);
        results
    }

    pub fn refresh(&mut self, menu: Option<PickerMenu>, prefs: &Saved) {
        let selected = self
            .index()
            .and_then(|index| self.visible.get(index))
            .copied();
        let footer = self.footer_active();
        let old_menu = menu.map(|menu| std::mem::replace(&mut self.menu, menu));
        self.ordered = self.menu.ordered(prefs);
        self.measure_sections();
        self.filter();

        if footer && self.has_footer() {
            self.cursor.index = Some(self.visible.len());
        } else if let Some(selected) = selected {
            let previous = &old_menu.as_ref().unwrap_or(&self.menu).rows[selected.index];
            let index = self
                .visible
                .iter()
                .position(|item| self.menu.rows[item.index].same_target(previous));
            self.cursor.index = index.or(self.cursor.index);
            self.star_focused &= index.is_some() && previous.key.is_some();
        }
    }

    pub fn search(&mut self, query: &str) {
        if self.query == query.trim() {
            return;
        }
        self.query = query.trim().to_owned();
        self.star_focused = false;
        self.filter();
    }

    fn filter(&mut self) {
        self.visible.clear();
        self.cursor.reset();
        if self.query.is_empty() {
            self.visible.extend_from_slice(&self.ordered);
            return;
        }
        let query = fold(&self.query);
        let terms: Vec<_> = query.split_whitespace().collect();
        let models = self.menu.kind == PickerKind::Models;
        self.visible
            .extend(self.ordered.iter().copied().filter(|item| {
                let row = &self.menu.rows[item.index];
                terms.iter().all(|&term| match term {
                    "is:recent" if models => item.recent,
                    _ => row.search.contains(term),
                })
            }));
        self.cursor
            .reconcile(Navigation::Menu, self.visible.len(), true);
    }

    pub fn highlight(&mut self, key: &ModelKey) {
        if let Some(index) = self
            .visible
            .iter()
            .position(|item| self.menu.rows[item.index].key.as_ref() == Some(key))
        {
            self.cursor.index = Some(index);
        }
    }

    pub fn hover(&mut self, index: usize, inside: bool) {
        if inside && index < self.count() {
            self.cursor.index = Some(index);
        } else if self.query.is_empty() && self.index() == Some(index) {
            self.cursor.reset();
        }
        self.star_focused = false;
    }

    pub fn navigate(&mut self, movement: Move) {
        self.cursor
            .navigate(Navigation::Menu, self.count(), movement);
        self.star_focused = false;
    }

    pub fn tab(&mut self, reverse: bool) {
        if !reverse && !self.star_focused && self.active().is_some_and(|row| row.key.is_some()) {
            self.star_focused = true;
        } else if reverse && self.star_focused {
            self.star_focused = false;
        } else {
            self.navigate(if reverse { Move::Up } else { Move::Down });
        }
    }

    pub fn index(&self) -> Option<usize> {
        self.cursor.index
    }

    pub fn footer_active(&self) -> bool {
        self.has_footer() && self.index() == Some(self.visible.len())
    }

    pub fn has_footer(&self) -> bool {
        self.menu.manage_harnesses
    }

    pub fn active(&self) -> Option<&Row> {
        self.row(self.index()?)
    }

    pub fn row(&self, index: usize) -> Option<&Row> {
        self.menu.rows.get(self.visible.get(index)?.index)
    }

    pub fn action(&self, index: usize) -> Option<PickerEvent> {
        if self.has_footer() && index == self.visible.len() {
            return Some(PickerEvent::Manage(None));
        }
        let row = self.row(index)?;
        if row.selected {
            return Some(PickerEvent::Dismiss);
        }
        Some(row.action.clone())
    }

    pub fn heading(&self, index: usize) -> Option<&str> {
        let item = self.visible.get(index)?;
        if index > 0 && !self.divider(index) {
            return None;
        }
        self.menu.heading(item)
    }

    pub fn divider(&self, index: usize) -> bool {
        index > 0
            && index < self.visible.len()
            && !self
                .menu
                .same_section(&self.visible[index - 1], &self.visible[index])
    }

    fn measure_sections(&mut self) {
        self.full_heading_count = 0;
        self.full_divider_count = 0;
        let sections = self.ordered.chunk_by(|a, b| self.menu.same_section(a, b));
        for (index, section) in sections.enumerate() {
            self.full_heading_count += usize::from(self.menu.heading(&section[0]).is_some());
            self.full_divider_count += usize::from(index > 0);
        }
    }

    pub(super) fn count(&self) -> usize {
        self.visible.len() + usize::from(self.has_footer())
    }
}

impl PickerMenu {
    fn same_section(&self, a: &Item, b: &Item) -> bool {
        if a.favorite || b.favorite {
            return a.favorite && b.favorite;
        }
        self.rows[a.index].same_group(&self.rows[b.index])
    }

    fn heading(&self, item: &Item) -> Option<&str> {
        let group = &self.rows[item.index].group;
        (!item.favorite && !group.is_empty()).then_some(group.as_str())
    }

    fn ordered(&self, prefs: &Saved) -> Vec<Item> {
        let mut ranks = HashMap::new();
        for (rank, key) in prefs.favorites.iter().enumerate() {
            ranks.entry(key).or_insert(rank);
        }
        let mut promoted = Vec::new();
        let mut rows = Vec::with_capacity(self.rows.len());
        for (index, row) in self.rows.iter().enumerate() {
            let rank = row.key.as_ref().and_then(|key| ranks.get(key));
            let item = Item {
                index,
                favorite: rank.is_some(),
                recent: row
                    .key
                    .as_ref()
                    .is_some_and(|key| prefs.recent.contains(key)),
            };
            if let Some(&rank) = rank {
                promoted.push((rank, item));
            } else {
                rows.push(item);
            }
        }
        promoted.sort_by_key(|(rank, _)| *rank);
        rows.splice(0..0, promoted.into_iter().map(|(_, item)| item));
        rows
    }
}

pub(super) fn fold(value: &str) -> String {
    if value.is_ascii() {
        return value.to_ascii_lowercase();
    }
    let accents = CodePointSetData::new::<Diacritic>();
    DecomposingNormalizer::new_nfd()
        .normalize_iter(value.chars())
        .filter(|c| c.is_ascii() || !accents.contains(*c))
        .flat_map(char::to_lowercase)
        .collect()
}
