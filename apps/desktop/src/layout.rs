mod bot;
mod control;
pub mod floating;
mod focus;
mod geometry;
mod local;
mod rearrange;
pub(crate) use rearrange::SplitDrop;
pub(crate) mod runner;
pub use local::{LocalTab, Subagent};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

pub const DIVIDER: f32 = 1.;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Direction {
    Left,
    Right,
    Up,
    Down,
}

impl Direction {
    pub fn horizontal(self) -> bool {
        matches!(self, Self::Right | Self::Left)
    }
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

    pub fn without(self, pane: &str) -> Option<Self> {
        self.retain(&mut |id| id != pane)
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
                    ratio: geometry::valid_ratio(ratio).unwrap_or(0.5),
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
                let mut first = Self::Leaf(key.clone());
                let mut second = Self::Leaf(id.to_owned());
                if matches!(direction, Direction::Left | Direction::Up) {
                    std::mem::swap(&mut first, &mut second);
                }
                *self = Self::Split {
                    direction: if direction.horizontal() {
                        Direction::Right
                    } else {
                        Direction::Down
                    },
                    ratio: 0.5,
                    first: Box::new(first),
                    second: Box::new(second),
                };
                true
            }
            Self::Split { first, second, .. } => {
                first.split(anchor, id, direction) || second.split(anchor, id, direction)
            }
            _ => false,
        }
    }

    fn earliest(&self, positions: &HashMap<&str, usize>) -> usize {
        match self {
            Self::Leaf(id) => positions[id.as_str()],
            Self::Split { first, second, .. } => {
                first.earliest(positions).min(second.earliest(positions))
            }
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Layout {
    pub tabs: Vec<Tree>,
    pub focus: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    floating: Vec<floating::Card>,
    last_active: std::collections::BTreeSet<String>,
    tab_ids: std::collections::BTreeMap<String, String>,
    order: Vec<String>,
    #[serde(skip)]
    popup_openers: HashMap<String, String>,
}

enum TabMode<'a> {
    Separate,
    Bot { main: Option<&'a str> },
}

impl Layout {
    pub(crate) fn remember_popup(&mut self, child: &str, opener: &str) {
        self.popup_openers.insert(child.into(), opener.into());
    }

    pub fn reconcile<'a>(&mut self, ids: impl IntoIterator<Item = &'a str>) {
        self.reconcile_tabs(ids, TabMode::Separate);
    }

    pub fn reconcile_bot<'a>(
        &mut self,
        ids: impl IntoIterator<Item = &'a str>,
        main: Option<&str>,
    ) {
        self.reconcile_tabs(ids, TabMode::Bot { main });
    }

    fn reconcile_tabs<'a>(&mut self, ids: impl IntoIterator<Item = &'a str>, mode: TabMode<'_>) {
        let ids: Vec<_> = ids.into_iter().filter(|id| !id.is_empty()).collect();
        let mut positions = HashMap::new();
        for (index, id) in ids.iter().enumerate() {
            positions.entry(*id).or_insert(index);
        }
        let selected_index = self.active_index();
        let mut tabs = self.surviving_tabs(&ids, &positions);
        self.last_active
            .retain(|id| positions.contains_key(id.as_str()));
        match mode {
            TabMode::Separate => {
                self.repair_tab_ids(&tabs);
                self.sort_tabs(&mut tabs, &positions);
            }
            TabMode::Bot { main } => {
                self.sort_tabs(&mut tabs, &positions);
                tabs = self.fold_bot_tabs(tabs, main);
                self.repair_tab_ids(&tabs);
            }
        }

        self.tabs = tabs;
        self.repair_floating();
        if self.active().is_none()
            && let Some(opener) = self.popup_openers.remove(&self.focus)
        {
            self.select(&opener);
        }
        self.popup_openers.retain(|child, opener| {
            positions.contains_key(child.as_str()) && positions.contains_key(opener.as_str())
        });
        if self.active().is_none() {
            self.focus = self
                .tabs
                .get(selected_index)
                .or(self.tabs.last())
                .map(|t| self.tab_focus(t).to_owned())
                .unwrap_or_default();
        }
    }

    fn surviving_tabs(&mut self, ids: &[&str], positions: &HashMap<&str, usize>) -> Vec<Tree> {
        let mut remaining: HashSet<_> = ids.iter().copied().collect();
        let mut tabs = Vec::with_capacity(self.tabs.len());
        for tab in std::mem::take(&mut self.tabs) {
            let lost_focus =
                !positions.contains_key(self.focus.as_str()) && tab.contains(&self.focus);
            let previous = (!positions.contains_key(tab.first())
                && matches!(tab, Tree::Split { .. }))
            .then(|| self.tab_id(&tab).to_owned());
            let Some(tree) = tab.retain(&mut |id| remaining.remove(id)) else {
                continue;
            };
            if let Some(id) = previous {
                self.tab_ids.insert(tree.first().to_owned(), id);
            }
            if lost_focus {
                self.focus = self.tab_focus(&tree).to_owned();
            }
            tabs.push(tree);
        }
        self.tab_ids.retain(|leaf, _| {
            positions.contains_key(leaf.as_str()) && !remaining.contains(leaf.as_str())
        });
        tabs.extend(
            ids.iter()
                .copied()
                .filter(|id| remaining.remove(id))
                .map(|id| Tree::Leaf(id.into())),
        );
        tabs
    }

    fn sort_tabs(&mut self, tabs: &mut [Tree], positions: &HashMap<&str, usize>) {
        if self.order.is_empty() {
            tabs.sort_by_cached_key(|tree| tree.earliest(positions));
        } else {
            let order: HashMap<_, _> = self
                .order
                .iter()
                .enumerate()
                .map(|(i, id)| (id.as_str(), i))
                .collect();
            tabs.sort_by_cached_key(|tree| {
                (
                    order.get(self.tab_id(tree)).copied().unwrap_or(usize::MAX),
                    tree.earliest(positions),
                )
            });
            self.order = tabs
                .iter()
                .map(|tree| self.tab_id(tree).to_owned())
                .collect();
        }
    }

    fn repair_tab_ids(&mut self, tabs: &[Tree]) {
        if self.tab_ids.is_empty() && tabs.iter().all(|tab| matches!(tab, Tree::Leaf(_))) {
            return;
        }
        let mut claimed = HashSet::with_capacity(tabs.len());
        let mut leaves = Vec::new();
        for tree in tabs {
            let mut id = self.tab_id(tree).to_owned();
            while id.is_empty() || !claimed.insert(id.clone()) {
                id = uuid::Uuid::new_v4().to_string();
            }
            leaves.clear();
            tree.leaves(&mut leaves);
            for leaf in &leaves {
                if *leaf != id && self.tab_ids.get(*leaf) != Some(&id) {
                    self.tab_ids.insert((*leaf).into(), id.clone());
                } else if *leaf == id && self.tab_ids.get(*leaf).is_some_and(|old| *old != id) {
                    self.tab_ids.remove(*leaf);
                }
            }
        }
    }

    pub fn select(&mut self, pane: &str) {
        let Some(tab) = self.tabs.iter().find(|tab| tab.contains(pane)) else {
            return;
        };
        self.last_active.retain(|id| !tab.contains(id));
        self.last_active.insert(pane.into());
        self.bring_to_front(pane);
        self.focus = pane.into();
    }

    pub fn tab_focus<'a>(&self, tree: &'a Tree) -> &'a str {
        let mut leaves = Vec::new();
        tree.leaves(&mut leaves);
        leaves
            .iter()
            .copied()
            .find(|id| *id == self.focus)
            .or_else(|| leaves.into_iter().find(|id| self.last_active.contains(*id)))
            .unwrap_or_else(|| tree.first())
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
        let Some(target) = self.tabs.iter().find(|tab| tab.contains(anchor)) else {
            return;
        };
        if pane == anchor {
            return;
        }
        let tab_id = self.tab_id(target).to_owned();
        self.remove_pane(pane);
        if self
            .tabs
            .iter_mut()
            .any(|tab| tab.split(anchor, pane, direction))
        {
            self.tab_ids.insert(pane.to_owned(), tab_id.clone());
            self.tab_ids.insert(anchor.to_owned(), tab_id);
            self.repair_floating();
            self.select(pane);
        }
    }

    pub fn detach(&mut self, pane: &str) {
        if !self
            .tabs
            .iter()
            .any(|tab| matches!(tab, Tree::Split { .. }) && tab.contains(pane))
        {
            return;
        }
        self.remove_pane(pane);
        self.append_tab(pane, true);
        self.repair_floating();
        self.select(pane);
    }

    fn remove_pane(&mut self, pane: &str) {
        self.tabs = std::mem::take(&mut self.tabs)
            .into_iter()
            .filter_map(|tab| tab.without(pane))
            .collect();
    }

    fn append_tab(&mut self, pane: &str, detached: bool) {
        self.tab_ids.remove(pane);
        if detached || self.tab(pane).is_some() {
            let mut id = uuid::Uuid::new_v4().to_string();
            while self.tab(&id).is_some() {
                id = uuid::Uuid::new_v4().to_string();
            }
            self.tab_ids.insert(pane.into(), id);
        }
        self.tabs.push(Tree::Leaf(pane.into()));
    }

    pub fn cycle(&mut self, step: isize, split: bool) {
        let mut choices = Vec::new();
        let index = if split && let Some(active) = self.active() {
            active.leaves(&mut choices);
            choices.retain(|id| !self.is_floating(id));
            let Some(index) = choices.iter().position(|id| *id == self.focus) else {
                return;
            };
            index
        } else {
            choices.extend(self.tabs.iter().map(|tab| self.tab_focus(tab)));
            self.active_index()
        };
        if !choices.is_empty() {
            let index = (index as isize + step).rem_euclid(choices.len() as isize);
            let next = choices[index as usize].to_owned();
            self.select(&next);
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
    fn split_navigation_skips_floating_cards_and_leaves_their_focus_intact() {
        let mut layout = Layout::default();
        layout.reconcile(["first", "card", "second"]);
        layout.group("card", "first", Direction::Right);
        layout.group("second", "card", Direction::Down);
        assert!(layout.float("card"));
        layout.cycle(1, true);
        assert_eq!(layout.focus, "card");
        layout.select("first");
        layout.cycle(1, true);
        assert_eq!(layout.focus, "second");
        layout.cycle(-1, true);
        assert_eq!(layout.focus, "first");
        layout.cycle(-1, true);
        assert_eq!(layout.focus, "second");
    }

    #[test]
    fn returned_anchor_cannot_steal_a_split_tab_identifier() {
        let mut layout = Layout::default();
        layout.reconcile(["a", "b", "other"]);
        layout.group("b", "a", Direction::Left);
        layout.reorder(vec!["other".into(), "a".into()]).unwrap();
        layout.reconcile(["b", "other"]);
        layout.reconcile(["a", "b", "other"]);
        assert_eq!(layout.tab("a").unwrap().first(), "b");
        assert_eq!(layout.focus, "b");
        let revived = layout.tab_id(&layout.tabs[2]).to_owned();
        assert_ne!(revived, "a");
        assert_eq!(layout.tab(&revived).unwrap().first(), "a");
        let mut restored: Layout =
            serde_json::from_slice(&serde_json::to_vec(&layout).unwrap()).unwrap();
        restored.reconcile(["a", "b", "other"]);
        assert_eq!(restored.tab("a").unwrap().first(), "b");
        assert_eq!(restored.tab(&revived).unwrap().first(), "a");
        restored
            .reorder(vec![revived, "a".into(), "other".into()])
            .unwrap();
    }

    #[test]
    fn stale_layout_data_and_detaching_a_missing_pane_do_not_duplicate_tabs() {
        let mut layout = Layout::default();
        layout.reconcile(["a", "b", "c"]);
        layout.tab_ids.insert("b".into(), "a".into());
        layout.reconcile(["a", "b", "c"]);
        layout.detach("missing");
        layout.detach("a");
        let ids = layout
            .tabs
            .iter()
            .map(|tree| layout.tab_id(tree))
            .collect::<HashSet<_>>();
        assert_eq!(ids.len(), 3);
        assert_eq!(layout.tab("a").unwrap().first(), "a");
        assert_eq!(layout.tabs.len(), 3);
    }

    #[test]
    fn closing_the_leading_leaf_of_a_legacy_split_keeps_its_tab_and_focus_after_reordering() {
        let mut layout: Layout = serde_json::from_value(serde_json::json!({
            "focus": "first",
            "tabs": [
                {"Split": {"direction": "Right", "ratio": -1.,
                    "first": {"Leaf": "first"}, "second": {"Leaf": "next"}}},
                {"Leaf": "other"}
            ]
        }))
        .unwrap();
        layout.reconcile(["first", "next", "other"]);
        assert_eq!(layout.active().unwrap().splits()[0].fractions, [0.5, 0.5]);
        layout.reconcile(["other", "next"]);
        assert_eq!(layout.active_index(), 1);
        assert_eq!(layout.focus, "next");
        assert_eq!(layout.tab("first").unwrap().first(), "next");
        layout.select("gone");
        assert_eq!(layout.focus, "next");
    }

    #[test]
    fn duplicate_or_stale_panes_cannot_survive_a_snapshot() {
        let mut layout = Layout {
            focus: "x".into(),
            tabs: vec![Tree::Leaf("x".into()), Tree::Leaf("x".into())],
            ..Default::default()
        };
        layout.reconcile(["x", "y", "x", ""]);
        assert_eq!(layout.tabs.len(), 2);
        assert_eq!(layout.tabs[0].first(), "x");
        layout.reconcile([]);
        assert!(layout.focus.is_empty());
        assert!(layout.active().is_none());
    }
}
