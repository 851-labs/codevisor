use std::collections::HashMap;

use crate::{
    ProjectPreferences, Selection,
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
    members: Vec<usize>,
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
        for (index, project) in catalog.projects.iter().enumerate() {
            let key = group_key(machine, project);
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
            row.selected |=
                current.is_some_and(|selected| selected.id.eq_ignore_ascii_case(&project.id));
            row.members.push(index);
        }
        for row in &mut rows {
            row.members.sort_by(|left, right| {
                let left = &catalog.projects[*left];
                let right = &catalog.projects[*right];
                left.member_order(right)
            });
        }
        let mut choices = Self {
            rows,
            matches: Matches::default(),
            star_focused: false,
        };
        choices.order(catalog, prefs, query);
        choices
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

    pub fn toggle(
        &mut self,
        key: &str,
        prefs: &mut ProjectPreferences,
        catalog: &Catalog,
        query: &str,
    ) {
        if self.index(key).is_none() {
            return;
        }
        prefs.toggle(key);
        self.order(catalog, prefs, query);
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

    fn order(&mut self, catalog: &Catalog, prefs: &ProjectPreferences, query: &str) {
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
        self.matches =
            Matches::new(self.rows.iter().map(|row| row.terms(catalog)), query).with_footer();
    }
}

impl Choice {
    pub fn project<'a>(&self, catalog: &'a Catalog) -> Option<&'a Project> {
        self.members
            .first()
            .and_then(|index| catalog.projects.get(*index))
    }

    pub fn draft(
        &self,
        catalog: &Catalog,
        machine: &str,
        prefs: &ProjectPreferences,
    ) -> Option<Draft> {
        let project = self.project(catalog)?.clone();
        let mut draft = Draft::new(project);
        if draft.project.is_git() {
            let shared = self
                .members
                .iter()
                .map(|&i| &catalog.projects[i])
                .filter(|project| project.is_git())
                .find_map(|project| project.default_run_location);
            let preferred = shared.unwrap_or_else(|| {
                if prefs.prefers_worktree(machine, &draft.project) {
                    Location::NewWorktree
                } else {
                    Location::ProjectDirectory
                }
            });
            draft.choose_location(preferred);
        }
        Some(draft)
    }

    fn terms(&self, catalog: &Catalog) -> String {
        if self.members.is_empty() {
            return "Projects No project".to_owned();
        }
        let mut terms = String::from("Projects");
        for &index in &self.members {
            let project = &catalog.projects[index];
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
