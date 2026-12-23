use super::{Direction, Tree};

#[derive(Clone, Copy)]
struct Region {
    left: f32,
    top: f32,
    right: f32,
    bottom: f32,
}

impl Region {
    const FULL: Self = Self {
        left: 0.,
        top: 0.,
        right: 1.,
        bottom: 1.,
    };

    fn divide(self, direction: Direction, ratio: f32) -> (Self, Self) {
        if direction.horizontal() {
            let x = self.left + (self.right - self.left) * ratio;
            (Self { right: x, ..self }, Self { left: x, ..self })
        } else {
            let y = self.top + (self.bottom - self.top) * ratio;
            (Self { bottom: y, ..self }, Self { top: y, ..self })
        }
    }

    fn distance(self, other: Self, direction: Direction) -> Option<f32> {
        let (edge, from, to, next_from, next_to) = match direction {
            Direction::Left => (
                self.left == other.right,
                self.top,
                self.bottom,
                other.top,
                other.bottom,
            ),
            Direction::Right => (
                self.right == other.left,
                self.top,
                self.bottom,
                other.top,
                other.bottom,
            ),
            Direction::Up => (
                self.top == other.bottom,
                self.left,
                self.right,
                other.left,
                other.right,
            ),
            Direction::Down => (
                self.bottom == other.top,
                self.left,
                self.right,
                other.left,
                other.right,
            ),
        };
        (edge && from < next_to && next_from < to)
            .then(|| ((from + to) - (next_from + next_to)).abs())
    }
}

impl Tree {
    fn regions<'a>(&'a self, area: Region, out: &mut Vec<(&'a str, Region)>) {
        match self {
            Self::Leaf(id) => out.push((id, area)),
            Self::Split {
                direction,
                ratio,
                first,
                second,
            } => {
                let (a, b) = area.divide(*direction, *ratio);
                first.regions(a, out);
                second.regions(b, out);
            }
        }
    }

    pub fn adjacent(&self, id: &str, direction: Direction) -> Option<&str> {
        let mut panes = Vec::new();
        self.regions(Region::FULL, &mut panes);
        let current = panes.iter().find(|(key, _)| *key == id)?.1;
        panes
            .into_iter()
            .filter_map(|(key, area)| Some((key, current.distance(area, direction)?)))
            .min_by(|(_, a), (_, b)| a.total_cmp(b))
            .map(|(key, _)| key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::Layout;

    #[test]
    fn focus_moves_across_the_correct_edge_in_a_nested_split() {
        use Direction::*;
        let mut layout = Layout::default();
        layout.reconcile(["a", "b", "c", "d", "other"]);
        layout.group("c", "a", Down);
        layout.group("b", "a", Left);
        layout.group("d", "c", Left);
        let tree = layout.active().unwrap();
        for (from, edge, to) in [
            ("a", Left, "b"),
            ("b", Down, "d"),
            ("d", Right, "c"),
            ("c", Up, "a"),
        ] {
            assert_eq!(tree.adjacent(from, edge), Some(to));
        }
        assert!(tree.adjacent("a", Right).is_none());
        assert!(tree.adjacent("absent", Down).is_none());
        assert!(tree.adjacent("b", Up).is_none());
    }

    #[test]
    fn left_and_top_splits_keep_the_parent_tab_position_and_focus() {
        let mut layout = Layout::default();
        layout.reconcile(["main", "tab", "left", "top"]);
        layout.group("left", "main", Direction::Left);
        layout.group("top", "main", Direction::Up);
        layout.select("main");
        layout.cycle(1, false);
        assert_eq!(layout.focus, "tab");
        layout.reconcile(["main", "tab", "left", "top"]);
        layout.cycle(-1, false);
        assert_eq!(layout.active_index(), 0);
        assert_eq!(layout.focus, "main");
        assert_eq!(
            layout.active().unwrap().adjacent("main", Direction::Up),
            Some("top")
        );
        layout.reconcile(["tab", "left", "top"]);
        assert!(layout.active().is_some());
    }
}
