use crate::menu::Kind;

#[derive(Clone, Copy)]
pub(crate) enum Move {
    First,
    Last,
    Up,
    Down,
}

#[derive(Default)]
pub(crate) struct Cursor {
    pub index: Option<usize>,
}

impl Cursor {
    pub fn reset(&mut self) {
        self.index = None;
    }

    pub fn reconcile(&mut self, kind: Kind, count: usize, searching: bool) {
        if count == 0 {
            self.reset();
        } else if kind == Kind::Slash {
            self.index = Some(self.index.unwrap_or(0).min(count - 1));
        } else if self.index.is_none_or(|i| i >= count) {
            self.index = searching.then_some(0);
        }
    }

    pub fn navigate(&mut self, kind: Kind, count: usize, movement: Move) {
        let Some(last) = count.checked_sub(1) else {
            self.reset();
            return;
        };
        let wraps = kind == Kind::Slash;
        self.index = Some(match (movement, self.index) {
            (Move::First, _) | (Move::Down, None) => 0,
            (Move::Last, _) | (Move::Up, None) => last,
            (Move::Up, Some(0)) if wraps => last,
            (Move::Down, Some(i)) if wraps && i == last => 0,
            (Move::Up, Some(i)) => i.saturating_sub(1),
            (Move::Down, Some(i)) => (i + 1).min(last),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slash_selection_wraps_and_clamps_when_the_catalog_shrinks() {
        let mut cursor = Cursor::default();
        cursor.reconcile(Kind::Slash, 3, false);
        assert_eq!(cursor.index, Some(0));
        cursor.navigate(Kind::Slash, 3, Move::Up);
        assert_eq!(cursor.index, Some(2));
        cursor.reconcile(Kind::Slash, 2, false);
        assert_eq!(cursor.index, Some(1));
        cursor.navigate(Kind::Slash, 2, Move::Down);
        assert_eq!(cursor.index, Some(0));
        cursor.reconcile(Kind::Slash, 0, true);
        assert_eq!(cursor.index, None);
    }

    #[test]
    fn model_menu_needs_explicit_navigation_or_a_search_and_stops_at_edges() {
        let mut cursor = Cursor::default();
        cursor.reconcile(Kind::Models, 3, false);
        assert_eq!(cursor.index, None);
        cursor.navigate(Kind::Models, 3, Move::Up);
        assert_eq!(cursor.index, Some(2));
        cursor.navigate(Kind::Models, 3, Move::Down);
        assert_eq!(cursor.index, Some(2));
        cursor.reset();
        cursor.reconcile(Kind::Models, 2, true);
        assert_eq!(cursor.index, Some(0));
        cursor.navigate(Kind::Models, 2, Move::Up);
        assert_eq!(cursor.index, Some(0));
        cursor.reconcile(Kind::Models, 0, true);
        assert_eq!(cursor.index, None);
    }
}
