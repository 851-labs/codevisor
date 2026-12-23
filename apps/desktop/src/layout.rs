use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Direction {
    Right,
    Down,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Tree {
    Leaf(String),
    Split {
        direction: Direction,
        ratio: f32,
        first: Box<Tree>,
        second: Box<Tree>,
    },
}

impl Tree {
    pub fn first(&self) -> &str {
        match self {
            Self::Leaf(id) => id,
            Self::Split { first, .. } => first.first(),
        }
    }

    pub fn leaves<'a>(&'a self, out: &mut Vec<&'a str>) {
        match self {
            Self::Leaf(id) => out.push(id),
            Self::Split { first, second, .. } => {
                first.leaves(out);
                second.leaves(out);
            }
        }
    }

    pub fn contains(&self, pane: &str) -> bool {
        match self {
            Self::Leaf(id) => id == pane,
            Self::Split { first, second, .. } => first.contains(pane) || second.contains(pane),
        }
    }

    fn retain(self, keep: &mut impl FnMut(&str) -> bool) -> Option<Self> {
        match self {
            Self::Leaf(ref id) => keep(id).then_some(self),
            Self::Split {
                direction,
                ratio,
                first,
                second,
            } => match (first.retain(keep), second.retain(keep)) {
                (Some(first), Some(second)) => Some(Self::Split {
                    direction,
                    ratio: ratio.clamp(0.1, 0.9),
                    first: Box::new(first),
                    second: Box::new(second),
                }),
                (a, b) => a.or(b),
            },
        }
    }

    fn split(&mut self, anchor: &str, id: &str, direction: Direction) -> bool {
        match self {
            Self::Leaf(key) if key == anchor => {
                *self = Self::Split {
                    direction,
                    ratio: 0.5,
                    first: Box::new(Self::Leaf(key.clone())),
                    second: Box::new(Self::Leaf(id.to_owned())),
                };
                true
            }
            Self::Split { first, second, .. } => {
                first.split(anchor, id, direction) || second.split(anchor, id, direction)
            }
            _ => false,
        }
    }

    pub fn resize(&mut self, first_id: &str, second_id: &str, value: f32) {
        if let Self::Split {
            first,
            second,
            ratio,
            ..
        } = self
        {
            if first.first() == first_id && second.first() == second_id {
                *ratio = value.clamp(0.1, 0.9);
            } else {
                first.resize(first_id, second_id, value);
                second.resize(first_id, second_id, value);
            }
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Layout {
    pub tabs: Vec<Tree>,
    pub focus: String,
}

impl Layout {
    pub fn reconcile<'a>(&mut self, ids: impl IntoIterator<Item = &'a str>) {
        let ids: Vec<_> = ids.into_iter().collect();
        let mut positions = HashMap::new();
        for (index, id) in ids.iter().enumerate() {
            positions.insert(*id, index);
        }
        let mut remaining: HashSet<_> = ids.iter().copied().collect();
        let selected_index = self.active_index();
        let old = std::mem::take(&mut self.tabs);
        let mut tabs: Vec<_> = old
            .into_iter()
            .filter_map(|tab| tab.retain(&mut |id| remaining.remove(id)))
            .collect();
        tabs.extend(
            ids.into_iter()
                .filter(|id| remaining.remove(id))
                .map(|id| Tree::Leaf(id.into())),
        );
        tabs.sort_by_key(|tree| positions[tree.first()]);
        self.tabs = tabs;
        if self.active().is_none() {
            self.focus = self
                .tabs
                .get(selected_index)
                .or(self.tabs.last())
                .map(|t| t.first().to_owned())
                .unwrap_or_default();
        }
    }

    pub fn active(&self) -> Option<&Tree> {
        self.tabs.iter().find(|t| t.contains(&self.focus))
    }

    pub fn active_index(&self) -> usize {
        self.tabs
            .iter()
            .position(|t| t.contains(&self.focus))
            .unwrap_or(0)
    }

    pub fn group(&mut self, pane: &str, anchor: &str, direction: Direction) {
        if pane == anchor || !self.tabs.iter().any(|tab| tab.contains(anchor)) {
            return;
        }
        let tabs = std::mem::take(&mut self.tabs);
        self.tabs = tabs
            .into_iter()
            .filter_map(|tab| tab.retain(&mut |id| id != pane))
            .collect();
        if self
            .tabs
            .iter_mut()
            .any(|tab| tab.split(anchor, pane, direction))
        {
            self.focus = pane.into();
        }
    }

    pub fn detach(&mut self, pane: &str) {
        let tabs = std::mem::take(&mut self.tabs);
        self.tabs = tabs
            .into_iter()
            .filter_map(|tab| tab.retain(&mut |id| id != pane))
            .collect();
        self.tabs.push(Tree::Leaf(pane.to_owned()));
        self.focus = pane.into();
    }

    pub fn cycle(&mut self, step: isize, split: bool) {
        let mut choices = Vec::new();
        let index = if split && let Some(active) = self.active() {
            active.leaves(&mut choices);
            choices.iter().position(|id| *id == self.focus).unwrap_or(0)
        } else {
            choices.extend(self.tabs.iter().map(Tree::first));
            self.active_index()
        };
        if !choices.is_empty() {
            let index = (index as isize + step).rem_euclid(choices.len() as isize);
            self.focus = choices[index as usize].to_owned();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_close_preserves_adjacent_splits_and_local_focus() {
        let mut layout = Layout::default();
        layout.reconcile(["1", "2", "3", "4"]);
        layout.group("2", "1", Direction::Right);
        layout.group("3", "2", Direction::Down);
        layout.reconcile(["4", "1", "3", "5"]);
        assert_eq!(layout.tabs.len(), 3);
        assert_eq!(layout.focus, "3");
        assert_eq!(layout.active_index(), 1);
        layout.cycle(-1, true);
        assert_eq!(layout.focus, "1");
        layout.reconcile(["4", "3", "5"]);
        assert_eq!(layout.focus, "3");
        layout.cycle(-1, false);
        assert_eq!(layout.focus, "4");
    }

    #[test]
    fn duplicate_or_stale_panes_cannot_survive_a_snapshot() {
        let mut layout = Layout {
            focus: "x".into(),
            tabs: vec![Tree::Leaf("x".into()), Tree::Leaf("x".into())],
        };
        layout.reconcile(["x", "y", "y"]);
        assert_eq!(layout.tabs.len(), 2);
        layout.reconcile([]);
        assert!(layout.focus.is_empty());
        assert!(layout.active().is_none());
    }
}
