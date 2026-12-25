use super::{Desk, Pane, is_primary};
use crate::desk::Command;
use crate::layout::{Layout, Tree};

impl Desk {
    pub(in crate::desk) fn main_pane(&self) -> Option<&Pane> {
        let ws = self.workspace()?;
        self.nav.panes_for(&ws.id).find(|p| is_primary(ws, p))
    }
}

impl Layout {
    pub(in crate::desk) fn apply_tab_command(
        &mut self,
        command: Command,
        main: Option<&str>,
    ) -> bool {
        use Command::*;
        let previous = self.focus.clone();
        match command {
            Float => return self.float(&previous),
            Dock => return self.dock(&previous),
            DetachSplit => {
                if !matches!(self.active(), Some(Tree::Split { .. })) {
                    return false;
                }
                self.detach(&previous);
                return true;
            }
            SelectTab(index) => {
                self.choose_tab(main, index);
            }
            NextItem | PreviousItem | NextTab | PreviousTab => {
                self.step_tab(main, matches!(command, NextItem | NextTab));
            }
            FocusSplit(direction) => {
                let destination = self
                    .docked()
                    .and_then(|tree| tree.adjacent(&self.focus, direction).map(str::to_owned));
                if let Some(id) = destination {
                    self.select(&id);
                }
            }
            PreviousSplit | NextSplit => {
                self.cycle(if command == PreviousSplit { -1 } else { 1 }, true)
            }
            _ => return false,
        }
        self.focus != previous
    }

    pub(in crate::desk) fn main_first(&self, main: Option<&str>) -> impl Iterator<Item = &Tree> {
        let index = main
            .and_then(|pane| self.tabs.iter().position(|tab| tab.contains(pane)))
            .unwrap_or(0);
        self.tabs.get(index).into_iter().chain(
            self.tabs
                .iter()
                .enumerate()
                .filter_map(move |(i, tab)| (i != index).then_some(tab)),
        )
    }

    pub(in crate::desk) fn choose_tab(&mut self, main: Option<&str>, index: usize) {
        let pane = self
            .main_first(main)
            .nth(index)
            .map(|tab| self.tab_focus(tab).to_owned());
        if let Some(pane) = pane {
            self.select(&pane);
        }
    }

    pub(in crate::desk) fn step_tab(&mut self, main: Option<&str>, next: bool) {
        let Some(index) = self
            .main_first(main)
            .position(|tab| tab.contains(&self.focus))
        else {
            return;
        };
        let count = self.tabs.len();
        self.choose_tab(
            main,
            if next {
                (index + 1) % count
            } else {
                (index + count - 1) % count
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::Direction;

    #[test]
    fn only_real_tab_changes_or_placement_commands_move_keyboard_focus() {
        use Command::*;
        let mut layout = Layout::default();
        layout.reconcile(["main", "file"]);
        let main = Some("main");
        for command in [
            SelectTab(0),
            SelectTab(8),
            NextSplit,
            FocusSplit(Direction::Left),
            DetachSplit,
        ] {
            assert!(!layout.apply_tab_command(command, main));
        }
        assert!(layout.apply_tab_command(SelectTab(1), main));
        assert!(!layout.apply_tab_command(SelectTab(1), main));
        layout.group("file", "main", Direction::Right);
        assert!(!layout.apply_tab_command(PreviousTab, main));
        assert!(layout.apply_tab_command(Float, main));
        assert!(layout.apply_tab_command(Dock, main));
        assert!(layout.apply_tab_command(DetachSplit, main));
    }

    #[test]
    fn numbered_and_relative_tabs_use_main_first_and_restore_the_last_focused_split() {
        let mut l = Layout::default();
        l.reconcile(["a", "b", "c", "main", "terminal"]);
        l.group("terminal", "main", Direction::Right);
        l.select("terminal");
        let main = Some("main");
        l.step_tab(main, true);
        assert_eq!(l.focus, "a");
        l.step_tab(main, false);
        assert_eq!(l.focus, "terminal");
        l.step_tab(main, false);
        assert_eq!(l.focus, "c");
        l.choose_tab(main, 2);
        assert_eq!(l.focus, "b");
        l.choose_tab(main, 0);
        assert_eq!(l.focus, "terminal");
        l.choose_tab(main, 7);
        assert_eq!(l.focus, "terminal");
        l.choose_tab(None, 0);
        assert_eq!(l.focus, "a");
    }

    #[test]
    fn detached_main_split_still_keeps_the_first_shortcut() {
        let mut l = Layout::default();
        l.reconcile(["main", "a", "b"]);
        l.group("main", "b", Direction::Left);
        l.detach("main");
        l.select("b");
        l.choose_tab(Some("main"), 0);
        assert_eq!(l.focus, "main");
        assert_eq!(l.main_first(None).count(), 3);
        assert_eq!(l.main_first(Some("gone")).count(), 3);
    }
}
