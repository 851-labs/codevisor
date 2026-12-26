use super::{Layout, Tree};
use std::collections::{HashMap, HashSet};

pub(super) struct ClosedTab {
    successor: Option<String>,
}

impl Layout {
    pub(super) fn prepare_close(&mut self, positions: &HashMap<&str, usize>) -> Option<ClosedTab> {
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
                let successor = self.tabs[tab_index + 1..]
                    .iter()
                    .find_map(|tree| tree.survivor(positions))
                    .map(str::to_owned);
                closed = Some(ClosedTab { successor });
            }
        }
        if let Some(pane) = new_focus {
            self.focus = pane;
        }
        closed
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

    pub(super) fn fallback_tab(&self, closed: Option<ClosedTab>) -> Option<&Tree> {
        let Some(closed) = closed else {
            return self.tabs.first();
        };
        let index = closed
            .successor
            .and_then(|pane| self.tabs.iter().position(|tree| tree.contains(&pane)))
            .unwrap_or(self.tabs.len());
        self.tabs.get(index.saturating_sub(1))
    }
}

impl Tree {
    fn survivor(&self, positions: &HashMap<&str, usize>) -> Option<&str> {
        match self {
            Self::Leaf(id) => positions.contains_key(id.as_str()).then_some(id),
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
