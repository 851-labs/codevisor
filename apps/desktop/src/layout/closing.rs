use super::{Layout, Tree};
use std::collections::{HashMap, HashSet};

pub(super) struct ClosedTab<'a> {
    order: Vec<&'a str>,
    index: usize,
    main: Option<&'a str>,
}

impl Layout {
    pub(super) fn prepare_close<'a>(
        &mut self,
        positions: &HashMap<&'a str, usize>,
        main: Option<&str>,
    ) -> Option<ClosedTab<'a>> {
        let mut removed = HashSet::new();
        self.last_active.retain(|id| {
            let keep = positions.contains_key(id.as_str());
            if !keep {
                removed.insert(id.clone());
            }
            keep
        });
        let lost_focus = !self.focus.is_empty() && !positions.contains_key(self.focus.as_str());
        if !lost_focus && removed.is_empty() {
            return None;
        }
        let mut closed = None;
        let mut new_focus = None;
        for (tab_index, tab) in self.tabs.iter().enumerate() {
            let focused = lost_focus && tab.contains(&self.focus);
            if !focused && (removed.is_empty() || matches!(tab, Tree::Leaf(_))) {
                continue;
            }
            let mut leaves = Vec::new();
            tab.leaves(&mut leaves);
            let Some(previous) = leaves.iter().copied().find(|&id| {
                if focused {
                    id == self.focus
                } else {
                    removed.contains(id)
                }
            }) else {
                continue;
            };
            if let Some(pane) = self.surviving_neighbor(previous, leaves, positions) {
                self.last_active.insert(pane.to_owned());
                if focused {
                    new_focus = Some(pane.to_owned());
                }
            } else if focused {
                closed = Some(self.closed_tab(tab_index, positions, main));
            }
        }
        if let Some(pane) = new_focus {
            self.focus = pane;
        }
        closed
    }

    fn closed_tab<'a>(
        &self,
        selected: usize,
        positions: &HashMap<&'a str, usize>,
        main: Option<&str>,
    ) -> ClosedTab<'a> {
        let primary = main
            .and_then(|id| self.tabs.iter().position(|tab| tab.contains(id)))
            .unwrap_or(0);
        let main = self.tabs[primary].survivor(positions);
        let mut order = Vec::with_capacity(self.tabs.len());
        order.extend(main);
        let mut index = 0;
        for (i, tab) in self.tabs.iter().enumerate() {
            if i == primary {
                continue;
            }
            if i == selected {
                index = order.len();
            } else {
                order.extend(tab.survivor(positions));
            }
        }
        ClosedTab { order, index, main }
    }

    fn surviving_neighbor<'a>(
        &self,
        previous: &str,
        mut leaves: Vec<&'a str>,
        positions: &HashMap<&str, usize>,
    ) -> Option<&'a str> {
        let slot = if self.is_floating(previous) {
            0
        } else {
            leaves
                .iter()
                .copied()
                .take_while(|&id| id != previous)
                .filter(|id| !self.is_floating(id))
                .count()
        };
        leaves.retain(|id| positions.contains_key(id));
        let first = leaves.first().copied();
        leaves.retain(|id| !self.is_floating(id));
        leaves
            .get(slot)
            .or_else(|| leaves.last())
            .copied()
            .or(first)
    }

    pub(super) fn fallback_tab(
        &self,
        closed: Option<ClosedTab<'_>>,
        visible: impl Fn(&Tree) -> bool,
    ) -> Option<&Tree> {
        let Some(closed) = closed else {
            return self.tabs.first();
        };
        let (left, right) = closed.order.split_at(closed.index);
        let tabs: HashMap<_, _> = self.tabs.iter().map(|tab| (tab.first(), tab)).collect();
        left.iter()
            .rev()
            .chain(right)
            .filter_map(|id| tabs.get(id).copied())
            .find(|tab| Some(tab.first()) == closed.main || visible(tab))
            .or_else(|| self.tabs.first())
    }
}

impl Tree {
    fn survivor<'a>(&self, positions: &HashMap<&'a str, usize>) -> Option<&'a str> {
        match self {
            Self::Leaf(id) => positions.get_key_value(id.as_str()).map(|(&id, _)| id),
            Self::Split { first, second, .. } => first
                .survivor(positions)
                .or_else(|| second.survivor(positions)),
        }
    }
}

#[cfg(test)]
mod proportions;
#[cfg(test)]
mod tests;
