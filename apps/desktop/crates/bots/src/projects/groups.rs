use super::Project;
use crate::{conversation::Bot, editor::Route};
use anyhow::{Context as _, Result, ensure};
use std::collections::{HashMap, HashSet};

#[derive(Clone)]
pub(crate) struct Choice {
    pub project: Project,
    pub source: Option<String>,
}

struct Group<'a> {
    project: &'a Project,
    source: Option<&'a str>,
    recent: (&'a str, &'a str),
}

pub(crate) fn choices<'a>(
    bot: &Bot,
    local: &'a [Project],
    peers: impl IntoIterator<Item = (&'a str, &'a [Project])>,
) -> Vec<Choice> {
    let attached: HashSet<_> = local
        .iter()
        .filter(|p| bot.has_project(&p.id))
        .filter_map(Project::repository)
        .collect();
    let mut groups: Vec<Group<'a>> = Vec::new();
    let mut positions = HashMap::<&str, usize>::new();
    let sources =
        std::iter::once((None, local)).chain(peers.into_iter().map(|(id, list)| (Some(id), list)));
    for (source, projects) in sources {
        for project in projects.iter().filter(|p| p.active()) {
            if let Some(key) = project.repository() {
                if attached.contains(key) {
                    continue;
                }
                if let Some(index) = positions.get(key) {
                    groups[*index].include(source, project);
                    continue;
                }
                positions.insert(key, groups.len());
            } else if source.is_none() && bot.has_project(&project.id) {
                continue;
            }
            groups.push(Group {
                project,
                source,
                recent: project.recency(),
            });
        }
    }
    groups.sort_by(|a, b| b.recent.cmp(&a.recent));
    groups
        .into_iter()
        .filter(|group| group.project.eligible())
        .map(|group| Choice {
            source: group.source.map(str::to_owned),
            project: group.project.clone(),
        })
        .collect()
}

impl<'a> Group<'a> {
    fn include(&mut self, source: Option<&'a str>, project: &'a Project) {
        self.recent = self.recent.max(project.recency());
        if self.source.is_none() && source.is_some() {
            return;
        }
        let rank = |p: &Project| (p.eligible(), p.remote().is_some());
        if (rank(project), project.recency()) > (rank(self.project), self.project.recency()) {
            self.project = project;
            self.source = source;
        }
    }
}

impl Project {
    pub fn setup_label(&self) -> Option<&'static str> {
        if !self.eligible() || self.locations.len() != 1 {
            return None;
        }
        if self.repo_key.is_none() && self.repo_url.is_none() {
            return Some("Publish & Set Up…");
        }
        self.remote().map(|_| "Set Up…")
    }

    pub fn remote(&self) -> Option<&str> {
        self.repo_url.as_ref()?.matching_url(self.repository()?)
    }

    pub(super) fn require_current<'a>(&self, projects: &'a [Project]) -> Result<&'a Project> {
        let mut matches = projects
            .iter()
            .filter(|p| p.id.eq_ignore_ascii_case(&self.id));
        let current = matches
            .next()
            .context("This project is no longer available.")?;
        ensure!(
            matches.next().is_none()
                && current.eligible()
                && current.name == self.name
                && current.created_at == self.created_at
                && current.origin == self.origin
                && current.repo_key == self.repo_key
                && current.repo_url == self.repo_url
                && current.locations == self.locations,
            "The project changed. Reopen bot settings to refresh it."
        );
        Ok(current)
    }

    pub fn git_folder(&self) -> Option<&str> {
        self.locations
            .first()
            .filter(|l| l.is_git_repository)
            .map(|l| l.folder_path.as_str())
    }
}

#[derive(Clone)]
pub(crate) struct Transfer {
    pub source: Route,
    pub project: Project,
}
