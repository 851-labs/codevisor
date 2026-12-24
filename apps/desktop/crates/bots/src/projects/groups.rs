use super::Project;
use crate::{conversation::Bot, editor::Route};
use anyhow::{Context as _, Result, ensure};
use std::collections::{HashMap, HashSet};
use url::Url;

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
    pub fn remote(&self) -> Option<&str> {
        let url = self.repo_url.as_deref()?.trim();
        let key = self.repository()?;
        (remote_key(url).as_deref() == Some(key)).then_some(url)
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
                && current.repository() == self.repository()
                && current.locations.first() == self.locations.first(),
            "The project changed. Reopen bot settings to refresh it."
        );
        Ok(current)
    }

    pub(super) fn validate_clone(&self, project: &Project) -> Result<()> {
        ensure!(
            project.eligible()
                && self.remote().is_some()
                && project.remote().is_some()
                && project.repository() == self.repository(),
            "The destination did not return the requested Git repository."
        );
        Ok(())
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

impl Transfer {
    pub(super) async fn verify(&self, target: &Route) -> Result<()> {
        self.source.check_transfer_to(target)?;
        self.source.verified().await?;
        let projects = Project::fetch(&self.source).await?;
        let current = self.project.require_current(&projects)?;
        ensure!(
            current.remote().is_some() && current.remote() == self.project.remote(),
            "The Git remote changed. Reopen bot settings to refresh it."
        );
        Ok(())
    }
}

fn remote_key(remote: &str) -> Option<String> {
    if remote.contains(['?', '#', '\\'])
        || remote.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return None;
    }
    let parsed;
    let (host, path) = if let Some(scp) = remote.strip_prefix("git@") {
        let (host, path) = scp.split_once(':')?;
        if !host
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'.' | b'_'))
        {
            return None;
        }
        (host, path)
    } else {
        let (scheme, _) = remote.split_once("://")?;
        parsed = Url::parse(remote).ok()?;
        if !matches!(scheme, "https" | "http" | "git" | "ssh")
            || parsed.password().is_some()
            || !(parsed.username().is_empty()
                || parsed.scheme() == "ssh" && parsed.username() == "git")
        {
            return None;
        }
        (parsed.host_str()?, parsed.path())
    };
    let host = host.trim_matches(['[', ']']);
    let path = path
        .trim_matches('/')
        .trim_start_matches('~')
        .trim_start_matches('/')
        .to_lowercase();
    let path = path.strip_suffix(".git").unwrap_or(&path);
    if host.is_empty() || path.is_empty() || path.split('/').any(|part| matches!(part, "." | ".."))
    {
        return None;
    }
    Some(format!("{}/{path}", host.to_lowercase()))
}
