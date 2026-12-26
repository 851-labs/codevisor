use crate::{
    MissingCheckout,
    catalog::{Catalog, Project},
    menu::{Matches, Move, Target},
    setup::{Draft, Location},
};

pub(in crate::picker) struct Options {
    pub(super) subject: Subject,
    pub(super) matches: Matches,
    pub(super) direct: bool,
}

pub(super) enum Subject {
    Project(Draft),
    Pending(MissingCheckout, Option<Draft>),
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
        let matches = Self::choices(Some(&draft), direct);
        Self {
            subject: Subject::Project(draft),
            direct,
            matches,
        }
    }

    pub fn pending(missing: MissingCheckout, catalog: &Catalog) -> Self {
        let restore = |project| Draft::restore(project, missing.new_worktree, catalog);
        if let Ok(Some(project)) = catalog.checkout(&missing.machine_id, &missing.repo_key) {
            return Self::new(restore(project), true);
        }
        let draft = catalog
            .members(Some(&missing.machine_id), &missing.repo_key)
            .into_iter()
            .next()
            .map(restore);
        Self {
            subject: Subject::Pending(missing, draft),
            direct: true,
            matches: Self::choices(None, true),
        }
    }

    pub(super) fn draft(&self) -> Option<&Draft> {
        match &self.subject {
            Subject::Project(draft) => Some(draft),
            Subject::Pending(_, draft) => draft.as_ref(),
        }
    }

    pub(super) fn location(&self) -> Location {
        match &self.subject {
            Subject::Project(draft) => draft.location,
            Subject::Pending(missing, _) if missing.new_worktree => Location::NewWorktree,
            Subject::Pending(..) => Location::ProjectDirectory,
        }
    }

    fn choices(draft: Option<&Draft>, direct: bool) -> Matches {
        let keys = Location::ALL
            .into_iter()
            .filter(|value| {
                *value == Location::ProjectDirectory || draft.is_none_or(|d| d.project.is_git())
            })
            .map(|value| format!("Run location {}", value.title()));
        let mut matches = Matches::new(keys, "");
        let worktree = draft.is_some_and(Draft::new_worktree);
        matches.set_footer(direct || worktree);
        if !direct {
            matches.highlight(Target::Row(usize::from(worktree)));
        }
        matches
    }

    pub(super) fn record(&mut self, project: Project) -> anyhow::Result<()> {
        let (Subject::Project(draft) | Subject::Pending(_, Some(draft))) = &mut self.subject else {
            anyhow::bail!("This checkout has not been created yet.");
        };
        let requested_worktree = draft.new_worktree();
        draft.record(project);
        if requested_worktree && !draft.project.is_git() {
            draft.choose_location(Location::ProjectDirectory);
            self.matches = Self::choices(Some(draft), self.direct);
            anyhow::bail!(
                "The project is no longer a Git repository. Choose the project directory."
            );
        }
        Ok(())
    }

    pub(super) fn rows(&self) -> impl Iterator<Item = (usize, Location)> + '_ {
        (0..self.matches.len())
            .filter_map(|i| self.matches.row(i))
            .map(|i| (i, Location::ALL[i]))
    }

    pub(super) fn navigate(&mut self, movement: Move) {
        self.matches.navigate(movement);
        if !self.direct
            && let Some(index) = self.matches.active()
        {
            self.choose(Location::ALL[index]);
        }
    }

    pub(super) fn accept(&mut self) -> Action {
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

    pub(super) fn choose(&mut self, location: Location) -> Action {
        let draft = match &mut self.subject {
            Subject::Pending(missing, draft) => {
                missing.new_worktree = location == Location::NewWorktree;
                let Some(draft) = draft else {
                    return Action::Confirm;
                };
                draft
            }
            Subject::Project(draft) => draft,
        };
        if location == Location::NewWorktree && !draft.project.is_git() {
            return Action::Stay;
        }
        draft.choose_location(location);
        if self.direct {
            draft.remember = true;
            return Action::Confirm;
        }
        self.matches.set_footer(draft.new_worktree());
        self.matches
            .highlight(Target::Row(usize::from(draft.new_worktree())));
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
    fn pending_location_only_updates_the_pending_group_after_confirmation() {
        let missing = MissingCheckout {
            machine_id: "to".into(),
            source: None,
            repo_key: "git.example/team/site".into(),
            name: "Site".into(),
            new_worktree: false,
        };
        let mut options = Options::pending(missing.clone(), &Catalog::default());
        options.matches.filter("worktree");
        assert_eq!(options.location(), Location::ProjectDirectory);
        assert_eq!(options.accept(), Action::Confirm);
        let Subject::Pending(updated, None) = options.subject else {
            panic!("A pending group must not become a project selection");
        };
        assert_eq!(
            updated,
            MissingCheckout {
                new_worktree: true,
                ..missing
            }
        );
    }

    fn checkout(machine: &str, key: &str) -> Project {
        serde_json::from_value(json!({
            "id":"app", "name":"Site", "createdAt":"2026-01-01", "repoKey":key,
            "locations":[{"id":"location", "projectId":"app", "serverId":machine,
                          "folderPath":format!("/{machine}/site"), "isGitRepository":true}]
        }))
        .unwrap()
    }

    #[test]
    fn a_pending_choice_remembers_only_existing_copies_and_retries_the_unconfirmed_one() {
        let missing = MissingCheckout {
            machine_id: "destination".into(),
            source: None,
            repo_key: "git.example/team/site".into(),
            name: "Site".into(),
            new_worktree: false,
        };
        let mut catalog = Catalog::default();
        catalog.adopt(&checkout("destination", "unrelated"));
        for machine in ["second", "first"] {
            let mut peer = Catalog::default();
            peer.adopt(&checkout(machine, &missing.repo_key));
            catalog.include_peer(machine, peer);
        }
        let mut options = Options::pending(missing.clone(), &catalog);
        options.navigate(Move::First);
        assert!(options.draft().unwrap().changes().is_none());
        assert_eq!(options.choose(Location::NewWorktree), Action::Confirm);
        for machine in ["first", "second"] {
            let (target, changes) = options.draft().unwrap().next_update().unwrap();
            assert_eq!(target.machine(), Some(machine));
            assert_eq!(json!(changes), json!({"defaultRunLocation":"newWorktree"}));
            let mut saved = target.clone();
            saved.default_run_location = Some(Location::NewWorktree);
            options.record(saved).unwrap();
            if machine == "first" {
                assert_eq!(options.choose(Location::NewWorktree), Action::Confirm);
            }
        }
        assert!(options.draft().unwrap().changes().is_none());
        let Subject::Pending(updated, _) = options.subject else {
            panic!("A source project must never replace the pending destination");
        };
        assert_eq!(
            updated,
            MissingCheckout {
                new_worktree: true,
                ..missing
            }
        );
    }

    #[test]
    fn a_checkout_created_while_pending_becomes_the_destination_and_keeps_the_current_choice() {
        let mut catalog = Catalog::default();
        let local = checkout("destination", "git.example/team/site");
        catalog.adopt(&local);
        let mut peer = Catalog::default();
        peer.adopt(&checkout("other", "git.example/team/site"));
        catalog.include_peer("other", peer);
        let missing = MissingCheckout {
            machine_id: "destination".into(),
            source: None,
            repo_key: "git.example/team/site".into(),
            name: "Site".into(),
            new_worktree: true,
        };
        let mut options = Options::pending(missing, &catalog);
        assert_eq!(options.location(), Location::NewWorktree);
        assert!(options.draft().unwrap().changes().is_none());
        assert_eq!(options.choose(Location::NewWorktree), Action::Confirm);
        let Subject::Project(draft) = options.subject else {
            panic!("The checkout is now on the selected machine");
        };
        assert!(draft.project.same_checkout(&local));
        assert_eq!(draft.members().count(), 2);
        assert!(draft.changes().is_some());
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
        assert_eq!(
            options.draft().unwrap().location,
            Location::ProjectDirectory
        );
        assert!(options.draft().unwrap().changes().is_none());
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
        assert!(!options.draft().unwrap().selection().new_worktree);
        assert!(options.draft().unwrap().next_update().is_none());
    }

    #[test]
    fn the_run_location_menu_commits_only_the_chosen_destination() {
        let mut options = options(true);
        assert_eq!(options.accept(), Action::Stay);
        options.navigate(Move::Last);
        assert_eq!(options.accept(), Action::Manage);
        options.navigate(Move::Up);
        assert!(!options.draft().unwrap().selection().new_worktree);
        assert!(options.draft().unwrap().changes().is_none());
        assert_eq!(options.accept(), Action::Confirm);
        assert!(options.draft().unwrap().selection().new_worktree);
        assert_eq!(
            serde_json::to_value(options.draft().unwrap().changes()).unwrap(),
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
        assert!(options.draft().unwrap().selection().new_worktree);
    }

    #[test]
    fn the_combined_picker_can_open_the_base_menu_from_the_keyboard_without_committing() {
        let mut options = options(false);
        options.navigate(Move::Down);
        assert!(options.draft().unwrap().selection().new_worktree);
        options.navigate(Move::Down);
        assert_eq!(options.accept(), Action::Branches);
        assert!(options.draft().unwrap().changes().is_none());
        options.navigate(Move::First);
        assert_eq!(options.accept(), Action::Confirm);
        assert!(!options.draft().unwrap().selection().new_worktree);
    }
}
