use super::{Direction, Layout, LocalTab, Tree, geometry::valid_ratio};
use desktop_control::{Edge, LayoutAction, SplitContext};
use std::collections::{HashMap, HashSet};

impl From<Edge> for Direction {
    fn from(edge: Edge) -> Self {
        match edge {
            Edge::Leading => Self::Left,
            Edge::Trailing => Self::Right,
            Edge::Top => Self::Up,
            Edge::Bottom => Self::Down,
        }
    }
}

const CHANGED: &str = "Split changed or is unavailable. Read client context again.";

impl Tree {
    fn ids(&self) -> Vec<String> {
        let mut ids = Vec::new();
        self.leaves(&mut ids);
        ids.into_iter().map(str::to_owned).collect()
    }

    pub fn splits(&self) -> Vec<SplitContext> {
        let mut splits = Vec::new();
        self.collect_splits(&mut Vec::new(), &mut splits);
        splits
    }

    fn collect_splits(&self, path: &mut Vec<usize>, splits: &mut Vec<SplitContext>) {
        if let Self::Split {
            direction,
            ratio,
            first,
            second,
        } = self
        {
            splits.push(SplitContext {
                branch_path: path.clone(),
                orientation: if direction.horizontal() {
                    "horizontal"
                } else {
                    "vertical"
                }
                .into(),
                fractions: vec![*ratio as f64, 1. - *ratio as f64],
                children: vec![first.ids(), second.ids()],
            });
            for (index, child) in [first, second].into_iter().enumerate() {
                path.push(index);
                child.collect_splits(path, splits);
                path.pop();
            }
        }
    }

    fn adjust(
        &mut self,
        path: &[usize],
        fractions: &[f64],
        expected: &[Vec<String>],
    ) -> Result<(), &'static str> {
        let Self::Split {
            ratio,
            first,
            second,
            ..
        } = self
        else {
            return Err(CHANGED);
        };
        match path {
            [0, rest @ ..] => return first.adjust(rest, fractions, expected),
            [1, rest @ ..] => return second.adjust(rest, fractions, expected),
            [] if expected == [first.ids(), second.ids()] => {}
            _ => return Err(CHANGED),
        }
        if let [a, b] = fractions
            && *a > 0.
            && *b > 0.
            && (a + b - 1.).abs() < 1e-6
            && let Some(value) = valid_ratio((a / (a + b)) as f32)
        {
            *ratio = value;
            return Ok(());
        }
        Err("Fractions must be positive and sum to 1")
    }
}

impl Layout {
    pub fn tab_id<'a>(&'a self, tree: &'a Tree) -> &'a str {
        self.tab_ids
            .get(tree.first())
            .map(String::as_str)
            .unwrap_or_else(|| tree.first())
    }

    pub fn tab(&self, id: &str) -> Option<&Tree> {
        self.tabs.iter().find(|t| self.tab_id(t) == id)
    }

    pub fn add_local(
        &mut self,
        tab: &LocalTab,
        split: Option<(&str, Direction)>,
        focus: bool,
    ) -> Result<(), &'static str> {
        if tab.id.is_empty() || self.tabs.iter().any(|tree| tree.contains(&tab.id)) {
            return Err("A new leaf needs a unique id");
        }
        if let Some((anchor, direction)) = split {
            let tree = self.require_leaf(anchor)?;
            if !tree.accepts_split(anchor) {
                return Err("This split is too deeply nested to save. Open a new tab instead.");
            }
            let previous = self.tab_focus(tree).to_owned();
            let selected = self.focus.clone();
            self.group(&tab.id, anchor, direction);
            if !focus {
                self.select(&previous);
                self.select(&selected);
            }
        } else {
            self.append_tab(&tab.id, false);
            if focus || self.active().is_none() {
                self.select(&tab.id);
            }
        }
        Ok(())
    }

    fn require_leaf(&self, id: &str) -> Result<&Tree, &'static str> {
        self.tabs
            .iter()
            .find(|tree| tree.contains(id))
            .ok_or("Leaf is unavailable")
    }

    pub fn reorder(&mut self, ids: Vec<String>) -> Result<(), &'static str> {
        let positions: HashMap<_, _> = ids
            .iter()
            .enumerate()
            .map(|(i, id)| (id.as_str(), i))
            .collect();
        let expected = self
            .tabs
            .iter()
            .map(|t| self.tab_id(t))
            .collect::<HashSet<_>>();
        if ids.len() != self.tabs.len()
            || expected.len() != ids.len()
            || positions.len() != ids.len()
            || !positions.keys().all(|id| expected.contains(id))
        {
            return Err("Supply every current tab id exactly once");
        }
        let lookup = &self.tab_ids;
        self.tabs.sort_by_key(|t| {
            positions[lookup
                .get(t.first())
                .map(String::as_str)
                .unwrap_or_else(|| t.first())]
        });
        self.order = ids;
        Ok(())
    }

    pub fn apply(
        &mut self,
        workspace: &str,
        action: LayoutAction,
        focus: bool,
    ) -> Result<Option<LocalTab>, &'static str> {
        let old_focus = self.focus.clone();
        match action {
            LayoutAction::NewTab => {
                let blank = LocalTab::new(workspace);
                self.add_local(&blank, None, focus)?;
                return Ok(Some(blank));
            }
            LayoutAction::Split { leaf_id, edge } => {
                let blank = LocalTab::new(workspace);
                self.add_local(&blank, Some((&leaf_id, edge.into())), focus)?;
                return Ok(Some(blank));
            }
            LayoutAction::Move {
                leaf_id,
                target_leaf_id,
                edge,
            } => {
                self.require_leaf(&leaf_id)?;
                if leaf_id == target_leaf_id {
                    return Err("Choose a different target leaf");
                }
                let target = self.require_leaf(&target_leaf_id)?;
                let previous = self.tab_focus(target).to_owned();
                self.group(&leaf_id, &target_leaf_id, edge.into());
                if !focus {
                    self.select(&previous);
                }
            }
            LayoutAction::Detach { leaf_id } => {
                if matches!(self.require_leaf(&leaf_id)?, Tree::Split { .. }) {
                    self.detach(&leaf_id);
                } else if focus {
                    self.select(&leaf_id);
                }
            }
            LayoutAction::Resize {
                tab_id,
                branch_path,
                fractions,
                expected_children,
            } => {
                let index = self
                    .tabs
                    .iter()
                    .position(|tree| self.tab_id(tree) == tab_id)
                    .ok_or("Tab is unavailable")?;
                self.tabs[index].adjust(&branch_path, &fractions, &expected_children)?;
            }
            LayoutAction::ReorderTabs { tab_ids } => self.reorder(tab_ids)?,
        }
        if !focus && self.focus != old_focus {
            self.select(&old_focus);
        }
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout() -> Layout {
        let mut layout = Layout::default();
        layout.reconcile(["a", "b", "c", "d"]);
        layout
    }

    #[test]
    fn returning_local_leaf_cannot_steal_a_surviving_tab_or_be_added_twice() {
        let mut layout = layout();
        layout.group("b", "a", Direction::Right);
        layout.reconcile(["b", "c", "d"]);
        let tab = LocalTab {
            workspace: "ws".into(),
            id: "a".into(),
            subagent: None,
        };
        layout.add_local(&tab, None, false).unwrap();
        let id = layout.tab_id(layout.tabs.last().unwrap()).to_owned();
        assert_ne!(id, "a");
        assert_eq!(layout.tab("a").unwrap().first(), "b");
        let original = layout.clone();
        for split in [None, Some(("c", Direction::Up))] {
            assert!(layout.add_local(&tab, split, true).is_err());
            assert_eq!(layout, original);
        }
        layout.reconcile(["a", "b", "c", "d"]);
        assert_eq!(layout.tab(&id).unwrap().first(), "a");
        assert_eq!(layout.focus, "b");
    }

    #[test]
    fn adding_a_left_split_preserves_tab_identity_and_selection() {
        let mut layout = layout();
        layout.select("c");
        let blank = layout
            .apply(
                "ws",
                LayoutAction::Split {
                    leaf_id: "b".into(),
                    edge: Edge::Leading,
                },
                false,
            )
            .unwrap()
            .unwrap();
        assert_eq!(layout.focus, "c");
        let tab = layout.tab("b").unwrap();
        assert_eq!(layout.tab_focus(tab), "b");
        let split = &tab.splits()[0];
        assert_eq!(split.orientation, "horizontal");
        assert_eq!(
            split.children,
            vec![vec![blank.id.clone()], vec!["b".into()]]
        );
        layout.reconcile(["a", "b", "c", "d", &blank.id]);
        let tab = layout.tab("b").unwrap();
        assert_eq!(layout.tab_focus(tab), "b");
        layout
            .apply(
                "ws",
                LayoutAction::Detach {
                    leaf_id: "b".into(),
                },
                false,
            )
            .unwrap();
        assert_eq!(layout.focus, "c");
        assert!(layout.tab("b").unwrap().contains(&blank.id));
        let actual = layout
            .tabs
            .iter()
            .map(|t| layout.tab_id(t))
            .collect::<HashSet<_>>();
        assert_eq!(actual.len(), layout.tabs.len());
    }

    #[test]
    fn resizing_rejects_stale_paths_swapped_children_and_invalid_ratios_atomically() {
        let mut layout = layout();
        layout.group("b", "a", Direction::Right);
        layout.group("c", "b", Direction::Up);
        let split = &layout.tab("a").unwrap().splits()[1];
        assert_eq!(split.branch_path, [1]);
        assert_eq!(split.orientation, "vertical");
        let request = |branch_path, fractions, expected_children| LayoutAction::Resize {
            tab_id: "a".into(),
            branch_path,
            fractions,
            expected_children,
        };
        let children = split.children.clone();
        let mut stale = children.clone();
        stale.reverse();
        let original = layout.clone();
        for invalid in [
            request(vec![], vec![0.3, 0.7], children.clone()),
            request(vec![1], vec![0.3, 0.7], stale),
            request(vec![1], vec![0.3, 0.6], children.clone()),
            request(vec![1], vec![0., 1.], children.clone()),
            request(vec![1], vec![f64::NAN, 1.], children.clone()),
            request(vec![2], vec![0.3, 0.7], children.clone()),
        ] {
            assert!(layout.apply("ws", invalid, false).is_err());
            assert_eq!(layout, original);
        }
        layout
            .apply("ws", request(vec![1], vec![0.25, 0.75], children), false)
            .unwrap();
        let result = layout.tab("a").unwrap().splits();
        assert_eq!(result[0].fractions, [0.5, 0.5]);
        assert_eq!(result[1].fractions, [0.25, 0.75]);
        let saved = serde_json::to_vec(&layout).unwrap();
        let mut restored: Layout = serde_json::from_slice(&saved).unwrap();
        restored.reconcile(["a", "b", "c", "d"]);
        for source in [&layout, &restored] {
            let tree = source.tab("a").unwrap();
            for (height, expected) in [(501., 250.), (801., 280.), (1201., 300.)] {
                let size = crate::layout::floating::Size {
                    width: 801.,
                    height,
                };
                assert_eq!(tree.leaf_size("c", size).unwrap().height, expected);
            }
            assert_eq!(tree.splits()[1].fractions, [0.25, 0.75]);
        }
    }

    #[test]
    fn move_and_reorder_validate_membership_and_keep_user_order_after_refresh() {
        let mut layout = layout();
        let original = layout.clone();
        for (from, to) in [("b", "b"), ("a", "ghost"), ("elsewhere", "a")] {
            let action = LayoutAction::Move {
                leaf_id: from.into(),
                target_leaf_id: to.into(),
                edge: Edge::Bottom,
            };
            assert!(layout.apply("ws", action, true).is_err());
            assert_eq!(layout, original);
        }
        for ids in [["a", "b", "b", "c"], ["a", "b", "c", "missing"]] {
            assert!(layout.reorder(ids.map(String::from).to_vec()).is_err());
            assert_eq!(layout, original);
        }
        layout
            .apply(
                "ws",
                LayoutAction::Move {
                    leaf_id: "d".into(),
                    target_leaf_id: "b".into(),
                    edge: Edge::Leading,
                },
                true,
            )
            .unwrap();
        assert_eq!(layout.focus, "d");
        assert_eq!(layout.tab("b").unwrap().ids(), ["d", "b"]);
        layout
            .reorder(["b", "a", "c"].map(String::from).to_vec())
            .unwrap();
        layout.reconcile(["a", "b", "c", "d", "extra"]);
        assert_eq!(layout.active_index(), 0);
        layout.cycle(1, false);
        assert_eq!(layout.focus, "a");
        assert_eq!(layout.tabs.last().unwrap().first(), "extra");
    }
}
