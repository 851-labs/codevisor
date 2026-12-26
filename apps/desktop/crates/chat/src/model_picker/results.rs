use std::collections::HashMap;

use icu_normalizer::DecomposingNormalizer;
use icu_properties::{CodePointSetData, props::Diacritic};

use crate::navigation::{Cursor, Move, Navigation};

use super::{
    PickerEvent, PickerMenu,
    choices::Row,
    preferences::{ModelKey, Saved},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Section {
    Favorite,
    Recent,
    Regular,
}

#[derive(Clone, Copy)]
pub(super) struct Item {
    pub index: usize,
    pub section: Section,
}

pub(super) struct Results {
    pub menu: PickerMenu,
    browsing: Vec<Item>,
    searching: Option<Vec<Item>>,
    pub visible: Vec<Item>,
    pub full_heading_count: usize,
    query: String,
    cursor: Cursor,
    pub star_focused: bool,
}

impl Results {
    pub fn new(menu: PickerMenu, prefs: &Saved) -> Self {
        let mut results = Self {
            menu,
            browsing: Vec::new(),
            searching: None,
            visible: Vec::new(),
            full_heading_count: 0,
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
        self.browsing = self.menu.ordered(&prefs.favorites, &prefs.recent);
        self.searching = self
            .browsing
            .iter()
            .any(|item| item.section == Section::Recent)
            .then(|| self.menu.ordered(&prefs.favorites, &[]));
        self.full_heading_count = self.heading_count(&self.browsing);
        if let Some(order) = &self.searching {
            self.full_heading_count = self.full_heading_count.max(self.heading_count(order));
        }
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
            self.visible.extend_from_slice(&self.browsing);
            return;
        }
        let query = fold(&self.query);
        let terms: Vec<_> = query.split_whitespace().collect();
        let order = self.searching.as_ref().unwrap_or(&self.browsing);
        self.visible.extend(order.iter().copied().filter(|item| {
            let row = &self.menu.rows[item.index];
            terms.iter().all(|term| row.search.contains(term))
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
        self.heading_in(&self.visible, index)
    }

    fn heading_count(&self, items: &[Item]) -> usize {
        (0..items.len())
            .filter(|&index| self.heading_in(items, index).is_some())
            .count()
    }

    fn heading_in(&self, items: &[Item], index: usize) -> Option<&str> {
        let item = items.get(index)?;
        let row = &self.menu.rows[item.index];
        if index > 0 {
            let prev = items[index - 1];
            let same_group =
                item.section != Section::Regular || self.menu.rows[prev.index].same_group(row);
            if prev.section == item.section && same_group {
                return None;
            }
        }
        Some(match item.section {
            Section::Favorite => "Favorites",
            Section::Recent => "Recent",
            Section::Regular => &row.group,
        })
    }

    fn count(&self) -> usize {
        self.visible.len() + usize::from(self.has_footer())
    }
}

impl PickerMenu {
    fn ordered(&self, favorites: &[ModelKey], recent: &[ModelKey]) -> Vec<Item> {
        let mut ranks = HashMap::new();
        for (section, keys) in [(Section::Favorite, favorites), (Section::Recent, recent)] {
            for (rank, key) in keys.iter().enumerate() {
                ranks.entry(key).or_insert((section, rank));
            }
        }
        let mut promoted = Vec::new();
        let mut rows = Vec::with_capacity(self.rows.len());
        for (index, row) in self.rows.iter().enumerate() {
            if let Some(&(section, rank)) = row.key.as_ref().and_then(|key| ranks.get(key)) {
                promoted.push((section, rank, index));
            } else {
                rows.push(Item {
                    index,
                    section: Section::Regular,
                });
            }
        }
        promoted.sort_unstable();
        rows.splice(
            0..0,
            promoted
                .into_iter()
                .map(|(section, _, index)| Item { index, section }),
        );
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
