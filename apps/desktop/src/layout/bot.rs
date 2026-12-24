use super::{Direction, Layout, Tree};

const MAX_NESTED_COLUMNS: usize = 32;

impl Layout {
    pub(super) fn fold_bot_tabs(&mut self, mut tabs: Vec<Tree>, main: Option<&str>) -> Vec<Tree> {
        self.order.clear();
        if tabs.len() < 2 {
            return tabs;
        }
        let index = main
            .and_then(|id| tabs.iter().position(|tab| tab.contains(id)))
            .unwrap_or(0);
        if !tabs.iter().any(|tab| tab.contains(&self.focus)) {
            self.focus = self.tab_focus(&tabs[index]).to_owned();
        }
        self.last_active.retain(|id| id == &self.focus);
        let conversation = tabs.remove(index);
        vec![conversation.append_tabs(tabs)]
    }
}

struct Column {
    tree: Tree,
    weight: f64,
}

impl Column {
    fn join(row: &mut impl Iterator<Item = Self>, count: usize) -> Self {
        if count == 1 {
            return row.next().expect("one tree per column");
        }
        let middle = count.div_ceil(2);
        let first = Self::join(row, middle);
        let second = Self::join(row, count - middle);
        let weight = first.weight + second.weight;
        Self {
            weight,
            tree: Tree::Split {
                direction: Direction::Right,
                ratio: (first.weight / weight) as f32,
                first: Box::new(first.tree),
                second: Box::new(second.tree),
            },
        }
    }
}

impl Tree {
    fn append_tabs(self, tabs: Vec<Self>) -> Self {
        let width = self.horizontal_columns();
        let mut row = Vec::with_capacity(width + tabs.len());
        if width > MAX_NESTED_COLUMNS {
            self.collect_columns(width as f64, &mut row);
        } else {
            row.push(Column {
                tree: self,
                weight: width as f64,
            });
        }
        row.extend(tabs.into_iter().map(|tree| Column { tree, weight: 1. }));
        let count = row.len();
        Column::join(&mut row.into_iter(), count).tree
    }

    fn horizontal_columns(&self) -> usize {
        match self {
            Self::Split {
                direction,
                first,
                second,
                ..
            } if direction.horizontal() => first.horizontal_columns() + second.horizontal_columns(),
            _ => 1,
        }
    }

    fn collect_columns(self, weight: f64, row: &mut Vec<Column>) {
        match self {
            Self::Split {
                direction,
                first,
                second,
                ratio,
            } if direction.horizontal() => {
                let share = f64::from(ratio);
                first.collect_columns(weight * share, row);
                second.collect_columns(weight * (1. - share), row);
            }
            tree => row.push(Column { tree, weight }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::{LocalTab, floating::Size};

    fn panes(layout: &Layout) -> Vec<&str> {
        assert_eq!(layout.tabs.len(), 1);
        let mut ids = Vec::new();
        layout.active().unwrap().leaves(&mut ids);
        ids
    }

    #[test]
    fn existing_tabs_keep_their_splits_and_active_pane_after_the_conversation_tab() {
        let mut layout = Layout::default();
        let ids = ["chat", "left", "file", "terminal", "log"];
        layout.reconcile(ids);
        layout.group("left", "chat", Direction::Left);
        layout.group("log", "terminal", Direction::Down);
        layout
            .reorder(vec!["terminal".into(), "chat".into(), "file".into()])
            .unwrap();
        layout.tabs[0].resize("terminal", "log", 0.25);
        layout.tabs[1].resize("left", "chat", 0.4);

        layout.reconcile_bot(ids, Some("chat"));

        assert_eq!(panes(&layout), ["left", "chat", "terminal", "log", "file"]);
        assert_eq!(layout.focus, "log");
        let root = layout.tab("chat").unwrap();
        let size = Size {
            width: 4003.,
            height: 1601.,
        };
        assert_eq!(root.leaf_size("terminal", size).unwrap().height, 400.);
        assert_eq!(root.leaf_size("log", size).unwrap().height, 1200.);
        for (id, expected) in [
            ("left", 800.),
            ("chat", 1200.),
            ("terminal", 1000.),
            ("file", 1000.),
        ] {
            assert_eq!(root.leaf_size(id, size).unwrap().width.round(), expected);
        }
    }

    #[test]
    fn snapshots_merge_remote_and_local_panes_once_and_keep_floating_focus() {
        let mut layout = Layout::default();
        layout.reconcile_bot(["remote", "chat", "remote", ""], Some("chat"));
        assert_eq!(panes(&layout), ["chat", "remote"]);
        assert_eq!(layout.focus, "chat");
        let local = LocalTab {
            workspace: "ws".into(),
            id: "local".into(),
            subagent: None,
        };
        layout.add_local(&local, None, true).unwrap();
        layout.reconcile_bot(["chat", "remote", "local"], Some("chat"));
        assert_eq!(layout.focus, "local");
        assert!(layout.float("local"));

        layout.reconcile_bot(["new", "local", "chat", "new"], Some("chat"));
        assert_eq!(panes(&layout), ["chat", "local", "new"]);
        assert_eq!(layout.focus, "local");
        assert_eq!(layout.cards().next().unwrap().pane, "local");
        let mut visible = Vec::new();
        let docked = layout.docked().unwrap();
        docked.leaves(&mut visible);
        assert_eq!(visible, ["chat", "new"]);

        let mut restored: Layout =
            serde_json::from_slice(&serde_json::to_vec(&layout).unwrap()).unwrap();
        restored.reconcile_bot(["chat", "new", "local"], Some("chat"));
        assert_eq!(restored, layout);
        restored.reconcile_bot(["chat", "new"], Some("chat"));
        assert_eq!(panes(&restored), ["chat", "new"]);
        assert_eq!(restored.focus, "chat");
        assert_eq!(restored.cards().count(), 0);
    }

    #[test]
    fn one_at_a_time_arrivals_survive_profile_restore_with_custom_widths() {
        let ids: Vec<_> = (0..100).map(|i| format!("pane-{i}")).collect();
        let mut layout = Layout::default();
        layout.reconcile_bot(["pane-0", "pane-1"], Some("pane-0"));
        layout.tabs[0].resize("pane-0", "pane-1", 0.75);
        for count in 3..=ids.len() {
            layout.reconcile_bot(ids[..count].iter().map(String::as_str), Some("pane-0"));
        }

        let saved = serde_json::to_vec(&layout).unwrap();
        let restored: Layout = serde_json::from_slice(&saved).unwrap();
        assert_eq!(panes(&restored), ids);
        let size = Size {
            width: 100_099.,
            height: 600.,
        };
        let root = restored.active().unwrap();
        assert_eq!(root.leaf_size("pane-0", size).unwrap().width.round(), 1500.);
        assert_eq!(root.leaf_size("pane-1", size).unwrap().width.round(), 500.);
        assert_eq!(
            root.leaf_size("pane-99", size).unwrap().width.round(),
            1000.
        );
    }

    #[test]
    fn a_missing_and_returning_conversation_keeps_the_surviving_tab_and_focus() {
        let mut layout = Layout::default();
        layout.reconcile_bot(["chat", "terminal"], Some("chat"));
        layout.reconcile_bot(["terminal"], None);
        assert_eq!(layout.focus, "terminal");
        assert_eq!(layout.tab("chat").unwrap().first(), "terminal");

        layout.reconcile_bot(["terminal", "chat", "chat"], Some("chat"));
        assert_eq!(panes(&layout), ["chat", "terminal"]);
        assert_eq!(layout.tab("chat").unwrap().first(), "chat");
        assert_eq!(layout.focus, "terminal");

        layout.reconcile_bot([], Some("chat"));
        assert!(layout.tabs.is_empty());
        assert!(layout.focus.is_empty());
    }

    #[test]
    fn an_explicit_split_can_measure_the_original_anchor_and_move_the_received_pane_once() {
        let mut layout = Layout::default();
        layout.reconcile_bot(["chat", "file"], Some("chat"));
        layout.group("file", "chat", Direction::Down);
        layout.reconcile_bot(["chat", "file", "link"], Some("chat"));
        let area = Size {
            width: 801.,
            height: 601.,
        };
        let before = layout
            .docked()
            .unwrap()
            .into_owned()
            .without("link")
            .unwrap();
        assert!(Direction::Left.can_split(before.leaf_size("file", area).unwrap()));
        layout.group("link", "file", Direction::Left);
        layout.reconcile_bot(["link", "file", "chat"], Some("chat"));
        assert_eq!(panes(&layout), ["chat", "link", "file"]);
        assert_eq!(layout.focus, "link");
        assert_eq!(
            layout
                .active()
                .unwrap()
                .leaf_size("chat", area)
                .unwrap()
                .width,
            801.
        );
    }
}
