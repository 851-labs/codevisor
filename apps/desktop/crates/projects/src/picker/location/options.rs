use crate::{
    catalog::Project,
    menu::{Matches, Move, Target},
    setup::{Draft, Location},
};

pub(super) struct Options {
    pub draft: Draft,
    pub matches: Matches,
    pub direct: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Action {
    Confirm,
    Manage,
    Branches,
    Stay,
}

impl Location {
    const ALL: [Self; 2] = [Self::ProjectDirectory, Self::NewWorktree];

    pub(super) fn title(self) -> &'static str {
        match self {
            Self::ProjectDirectory => "Project directory",
            Self::NewWorktree => "New worktree",
        }
    }
}

impl Options {
    pub fn new(draft: Draft, direct: bool) -> Self {
        let matches = Self::choices(&draft, direct);
        Self {
            draft,
            direct,
            matches,
        }
    }

    fn choices(draft: &Draft, direct: bool) -> Matches {
        let keys = Location::ALL
            .into_iter()
            .filter(|value| *value == Location::ProjectDirectory || draft.project.is_git())
            .map(|value| format!("Run location {}", value.title()));
        let mut matches = Matches::new(keys, "");
        matches.set_footer(direct || draft.new_worktree());
        if !direct {
            matches.highlight(Target::Row(usize::from(draft.new_worktree())));
        }
        matches
    }

    pub fn record(&mut self, project: Project) -> anyhow::Result<()> {
        let requested_worktree = self.draft.new_worktree();
        self.draft.record(project);
        if requested_worktree && !self.draft.project.is_git() {
            self.draft.choose_location(Location::ProjectDirectory);
            self.matches = Self::choices(&self.draft, self.direct);
            anyhow::bail!(
                "The project is no longer a Git repository. Choose the project directory."
            );
        }
        Ok(())
    }

    pub fn rows(&self) -> impl Iterator<Item = (usize, Location)> + '_ {
        (0..self.matches.len())
            .filter_map(|i| self.matches.row(i))
            .map(|i| (i, Location::ALL[i]))
    }

    pub fn navigate(&mut self, movement: Move) {
        self.matches.navigate(movement);
        if !self.direct
            && let Some(index) = self.matches.active()
        {
            self.choose(Location::ALL[index]);
        }
    }

    pub fn accept(&mut self) -> Action {
        match self.matches.target() {
            Some(Target::Row(index)) => {
                self.choose(Location::ALL[index]);
                Action::Confirm
            }
            Some(Target::Footer) if self.direct => Action::Manage,
            Some(Target::Footer) => Action::Branches,
            None => Action::Stay,
        }
    }

    pub fn choose(&mut self, location: Location) -> Action {
        if location == Location::NewWorktree && !self.draft.project.is_git() {
            return Action::Stay;
        }
        self.draft.choose_location(location);
        if self.direct {
            self.draft.remember = true;
            return Action::Confirm;
        }
        self.matches.set_footer(self.draft.new_worktree());
        self.matches
            .highlight(Target::Row(usize::from(self.draft.new_worktree())));
        Action::Stay
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn options(direct: bool) -> Options {
        let project = serde_json::from_value(json!({
            "id":"app","name":"App","createdAt":"2026-03-10",
            "locations":[{"folderPath":"/src/App","isGitRepository":true}],
            "worktreeBase":{"remote":"origin","branch":"trunk"},
            "defaultRunLocation":"projectDirectory"
        }))
        .unwrap();
        Options::new(Draft::new(project), direct)
    }

    #[test]
    fn directory_only_projects_never_offer_or_accept_the_worktree_action() {
        let project = serde_json::from_value(json!({
            "id":"app", "name":"App", "createdAt":"2026-03-10",
            "locations":[{"folderPath":"/src/App","isGitRepository":false}],
            "defaultRunLocation":"newWorktree"
        }))
        .unwrap();
        let mut options = Options::new(Draft::new(project), true);
        assert_eq!(
            options.rows().collect::<Vec<_>>(),
            [(0, Location::ProjectDirectory)]
        );
        assert_eq!(options.choose(Location::NewWorktree), Action::Stay);
        options.navigate(Move::Down);
        options.navigate(Move::Down);
        assert_eq!(options.accept(), Action::Manage);
        assert_eq!(options.draft.location, Location::ProjectDirectory);
        assert!(options.draft.changes().is_none());
    }

    #[test]
    fn losing_git_during_a_save_requires_a_fresh_choice_and_clears_worktree_edits() {
        let mut options = options(true);
        options.choose(Location::NewWorktree);
        let saved = serde_json::from_value(json!({
            "id":"app", "name":"App", "createdAt":"2026-03-10",
            "locations":[{"folderPath":"/src/App","isGitRepository":false}],
            "defaultRunLocation":"newWorktree"
        }))
        .unwrap();
        assert!(options.record(saved).is_err());
        assert_eq!(options.accept(), Action::Stay);
        assert_eq!(options.rows().count(), 1);
        options.navigate(Move::First);
        assert_eq!(options.accept(), Action::Confirm);
        assert!(!options.draft.selection().new_worktree);
        assert!(options.draft.next_update().is_none());
    }

    #[test]
    fn the_run_location_menu_commits_only_the_chosen_destination() {
        let mut options = options(true);
        assert_eq!(options.accept(), Action::Stay);
        options.navigate(Move::Last);
        assert_eq!(options.accept(), Action::Manage);
        options.navigate(Move::Up);
        assert!(!options.draft.selection().new_worktree);
        assert!(options.draft.changes().is_none());
        assert_eq!(options.accept(), Action::Confirm);
        assert!(options.draft.selection().new_worktree);
        assert_eq!(
            serde_json::to_value(options.draft.changes()).unwrap(),
            json!({"defaultRunLocation":"newWorktree"})
        );
    }

    #[test]
    fn searching_locations_keeps_the_management_footer_out_of_the_choices() {
        let mut options = options(true);
        options.matches.filter("WORKTREE");
        assert_eq!(
            options.rows().collect::<Vec<_>>(),
            [(1, Location::NewWorktree)]
        );
        assert_eq!(options.accept(), Action::Confirm);
        options.matches.filter("sandbox");
        assert_eq!(options.rows().count(), 0);
        assert_eq!(options.accept(), Action::Manage);
        assert!(options.draft.selection().new_worktree);
    }

    #[test]
    fn the_combined_picker_can_open_the_base_menu_from_the_keyboard_without_committing() {
        let mut options = options(false);
        options.navigate(Move::Down);
        assert!(options.draft.selection().new_worktree);
        options.navigate(Move::Down);
        assert_eq!(options.accept(), Action::Branches);
        assert!(options.draft.changes().is_none());
        options.navigate(Move::First);
        assert_eq!(options.accept(), Action::Confirm);
        assert!(!options.draft.selection().new_worktree);
    }
}
