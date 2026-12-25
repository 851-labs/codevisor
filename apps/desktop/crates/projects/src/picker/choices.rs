use std::collections::HashMap;

use crate::{
    MissingCheckout, ProjectPreferences, Selection,
    catalog::{Catalog, Project},
    menu::{Command, Matches, Target},
    preferences::{NO_PROJECT, group_key},
    setup::{Draft, Location},
};

#[cfg(test)]
mod tests;

pub(super) struct Choices {
    pub rows: Vec<Choice>,
    pub matches: Matches,
    pub star_focused: bool,
}

pub(super) struct Choice {
    pub key: String,
    pub selected: bool,
    pub favorite: bool,
    order: usize,
    members: Vec<Project>,
}

pub(super) enum Pick {
    NoProject,
    Project(Draft),
    Folder(Project),
    Missing(MissingCheckout),
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Action {
    Pick(usize),
    Favorite(usize),
    Footer,
    Dismiss,
    Handled,
    Pass,
}

impl Choices {
    pub fn new(
        catalog: &Catalog,
        machine: &str,
        current: Option<&Selection>,
        prefs: &ProjectPreferences,
        query: &str,
    ) -> Self {
        let mut rows = vec![Choice {
            key: NO_PROJECT.into(),
            selected: current.is_none(),
            favorite: false,
            order: 0,
            members: vec![],
        }];
        let mut indices = HashMap::new();
        for project in catalog.for_picker() {
            let key = group_key(project.machine().unwrap_or(machine), project);
            let position = indices.entry(key.clone()).or_insert_with(|| {
                let order = rows.len();
                rows.push(Choice {
                    key,
                    order,
                    selected: false,
                    favorite: false,
                    members: vec![],
                });
                order
            });
            let row = &mut rows[*position];
            row.selected |= project.belongs_to(machine)
                && current.is_some_and(|selected| selected.id.eq_ignore_ascii_case(&project.id));
            row.members.push(project.clone());
        }
        for row in &mut rows {
            row.members.sort_by(Project::member_order);
        }
        let mut choices = Self {
            rows,
            matches: Matches::default(),
            star_focused: false,
        };
        choices.order(prefs, query);
        choices
    }

    pub fn mark_missing(&mut self, missing: &MissingCheckout) {
        let key = format!("repo|{}", missing.repo_key);
        for row in &mut self.rows {
            row.selected = match &missing.source {
                Some(source) => row.members.iter().any(|p| source.matches(p)),
                None => row.key == key,
            };
        }
    }

    pub fn filter(&mut self, query: &str) {
        self.star_focused = false;
        self.matches.filter(query);
    }

    pub fn divider_before(&self, position: usize) -> bool {
        let Some(previous) = position.checked_sub(1).and_then(|i| self.matches.row(i)) else {
            return false;
        };
        self.rows[previous].favorite
            && self
                .matches
                .row(position)
                .is_some_and(|i| !self.rows[i].favorite)
    }

    pub fn restore(&mut self, key: &str) {
        if let Some(index) = self.index(key) {
            self.matches.highlight(Target::Row(index));
        }
    }

    pub fn index(&self, key: &str) -> Option<usize> {
        self.rows.iter().position(|row| row.key == key)
    }

    pub fn toggle(&mut self, key: &str, prefs: &mut ProjectPreferences, query: &str) {
        if self.index(key).is_none() {
            return;
        }
        prefs.toggle(key);
        self.order(prefs, query);
        self.restore(key);
    }

    pub fn command(&mut self, command: Command) -> Action {
        let target = self.matches.target();
        match command {
            Command::Dismiss => return Action::Dismiss,
            Command::Move(movement) => {
                self.matches.navigate(movement);
                if self.matches.target() != target {
                    self.star_focused = false;
                }
            }
            Command::Tab | Command::BackTab if self.star_focused => self.star_focused = false,
            Command::Tab if self.matches.active().is_some() => self.star_focused = true,
            Command::Favorite => {
                return self.matches.active().map_or(Action::Pass, Action::Favorite);
            }
            Command::Accept | Command::Space if self.star_focused => {
                return self
                    .matches
                    .active()
                    .map_or(Action::Handled, Action::Favorite);
            }
            Command::Accept => {
                return match target {
                    Some(Target::Row(index)) => Action::Pick(index),
                    Some(Target::Footer) => Action::Footer,
                    None => Action::Handled,
                };
            }
            _ => return Action::Pass,
        }
        Action::Handled
    }

    fn order(&mut self, prefs: &ProjectPreferences, query: &str) {
        let ranks: HashMap<_, _> = prefs
            .favorites
            .iter()
            .enumerate()
            .rev()
            .map(|(i, id)| (id.as_str(), i))
            .collect();
        for row in &mut self.rows {
            row.favorite = ranks.contains_key(row.key.as_str());
        }
        self.rows.sort_by_key(|row| {
            (
                ranks.get(row.key.as_str()).copied().unwrap_or(usize::MAX),
                row.order,
            )
        });
        self.matches = Matches::new(self.rows.iter().map(Choice::terms), query).with_footer();
    }
}

impl Choice {
    pub fn project(&self) -> Option<&Project> {
        self.members.first()
    }

    pub fn member(&self, machine: &str) -> Option<&Project> {
        self.members
            .iter()
            .find(|project| project.belongs_to(machine))
    }

    pub fn pick(&self, machine: &str, prefs: &ProjectPreferences) -> Option<Pick> {
        if self.key == NO_PROJECT {
            return Some(Pick::NoProject);
        }
        let shared = self
            .members
            .iter()
            .filter(|project| project.is_git())
            .find_map(|project| project.default_run_location);
        if let Some(project) = self.member(machine) {
            let mut draft = Draft::new(project.clone());
            if project.is_git() {
                draft.choose_location(shared.unwrap_or_else(|| {
                    if prefs.prefers_worktree(machine, project) {
                        Location::NewWorktree
                    } else {
                        Location::ProjectDirectory
                    }
                }));
            }
            return Some(Pick::Project(draft));
        }
        let primary = self.project()?;
        if primary.can_publish() {
            return Some(Pick::Folder(primary.clone()));
        }
        if !primary.is_git() {
            return None;
        }
        Some(Pick::Missing(MissingCheckout {
            machine_id: machine.into(),
            source: None,
            repo_key: primary.repository()?.into(),
            name: primary.name.clone(),
            new_worktree: shared.map_or_else(
                || {
                    self.members.iter().any(|member| {
                        member
                            .machine()
                            .is_some_and(|source| prefs.prefers_worktree(source, member))
                    })
                },
                |location| location == Location::NewWorktree,
            ),
        }))
    }

    fn terms(&self) -> String {
        if self.members.is_empty() {
            return "Projects No project".to_owned();
        }
        let mut terms = String::from("Projects");
        for project in &self.members {
            for term in [
                &project.name,
                project.path(),
                project.repository().unwrap_or_default(),
            ] {
                terms.push(' ');
                terms.push_str(term);
            }
            if crate::paths::windows(project.path()) {
                terms.push(' ');
                terms.push_str(&project.path().replace('\\', "/"));
                terms.push(' ');
                terms.push_str(&project.path().replace('/', "\\"));
            }
        }
        terms
    }
}
