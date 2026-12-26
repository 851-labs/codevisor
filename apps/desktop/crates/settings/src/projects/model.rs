use super::*;
use anyhow::{Context as _, ensure};
use desktop_ui::project_defaults::{self, OfflineCheckout, Status};
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Project {
    pub id: String,
    pub name: String,
    pub repo_key: Option<String>,
    pub repo_url: Option<String>,
    pub worktree_base: Option<Base>,
    pub default_run_location: Option<String>,
    created_at: String,
    origin: Option<String>,
}

#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Location {
    pub id: String,
    server_id: String,
    project_id: String,
    pub folder_path: String,
    #[serde(default)]
    pub is_git_repository: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Record {
    #[serde(flatten)]
    project: Project,
    locations: Vec<Location>,
    #[serde(default)]
    is_scratch: bool,
    #[serde(default)]
    is_bot: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Session {
    project_id: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
pub(super) struct Base {
    pub remote: String,
    pub branch: String,
}

#[derive(Clone)]
pub(super) struct Checkout {
    pub machine: Machine,
    pub project: Project,
    pub location: Location,
}

pub(super) struct Group {
    pub id: String,
    pub members: Vec<Checkout>,
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum NamePart {
    Number(usize, Vec<u8>),
    Text(Vec<u8>),
}

fn name_order(name: &str) -> Vec<NamePart> {
    name.to_lowercase()
        .as_bytes()
        .chunk_by(|left, right| left.is_ascii_digit() == right.is_ascii_digit())
        .map(|part| {
            if !part[0].is_ascii_digit() {
                return NamePart::Text(part.to_vec());
            }
            let start = part
                .iter()
                .position(|&digit| digit != b'0')
                .unwrap_or(part.len());
            let digits = &part[start..];
            NamePart::Number(digits.len(), digits.to_vec())
        })
        .collect()
}

impl Group {
    pub fn by_repository(checkouts: Vec<Checkout>) -> Vec<Self> {
        let mut members = BTreeMap::<String, Vec<Checkout>>::new();
        for checkout in checkouts {
            let key = checkout
                .project
                .repo_key
                .as_ref()
                .map(|key| format!("repo|{key}"))
                .unwrap_or_else(|| checkout.route());
            members.entry(key).or_default().push(checkout);
        }

        let mut groups: Vec<_> = members
            .into_iter()
            .map(|(id, mut members)| {
                members.sort_by(|a, b| {
                    a.project
                        .created_at
                        .cmp(&b.project.created_at)
                        .then_with(|| a.machine.id().cmp(b.machine.id()))
                        .then_with(|| {
                            a.project
                                .id
                                .to_ascii_uppercase()
                                .cmp(&b.project.id.to_ascii_uppercase())
                        })
                });
                Self { id, members }
            })
            .collect();
        groups.sort_by_cached_key(|group| name_order(&group.primary().project.name));
        groups
    }

    pub fn primary(&self) -> &Checkout {
        &self.members[0]
    }

    pub fn matches_route(&self, route: &str) -> bool {
        if route.starts_with("repo|") {
            return self.id == route;
        }
        if let Some(member) = route.strip_prefix("project|") {
            return member.split_once('|').is_some_and(|(machine, id)| {
                self.members
                    .iter()
                    .any(|c| c.machine.id() == machine && c.project.id.eq_ignore_ascii_case(id))
            });
        }
        self.members
            .iter()
            .any(|c| c.machine.current() && c.project.id.eq_ignore_ascii_case(route))
    }

    pub fn sync_status<'a>(&self, cx: &'a App) -> Option<&'a Status> {
        self.git().find_map(|checkout| {
            project_defaults::status(
                checkout.machine.connection(),
                checkout.project.repo_key.as_deref()?,
                cx,
            )
        })
    }

    pub fn offline_locations<'a>(
        &'a self,
        status: Option<&'a Status>,
    ) -> impl Iterator<Item = &'a OfflineCheckout> {
        status
            .into_iter()
            .flat_map(|s| s.offline.iter())
            .filter(|copy| {
                !self
                    .members
                    .iter()
                    .any(|member| member.machine.id().eq_ignore_ascii_case(&copy.server))
            })
    }

    pub fn matches_search(&self, query: &str, status: Option<&Status>) -> bool {
        let matches = |text: &str| text.to_lowercase().contains(query);
        query.is_empty()
            || self.members.iter().any(|c| {
                matches(&c.project.name)
                    || matches(c.machine.name())
                    || matches(&c.location.folder_path)
                    || c.project
                        .repo_key
                        .as_deref()
                        .is_some_and(|key| matches(&public_repo(key)))
            })
            || self
                .offline_locations(status)
                .any(|row| matches(&row.name) || matches(&row.path))
    }

    pub fn git(&self) -> impl Iterator<Item = &Checkout> {
        self.members.iter().filter(|c| c.location.is_git_repository)
    }

    pub fn chosen_base(&self) -> Option<&Base> {
        self.git().find_map(|c| c.project.worktree_base.as_ref())
    }

    pub fn current_base(&self) -> Base {
        self.chosen_base().cloned().unwrap_or_else(|| Base {
            remote: "origin".into(),
            branch: "main".into(),
        })
    }

    pub fn run_location(&self) -> Option<&str> {
        self.git()
            .find_map(|c| c.project.default_run_location.as_deref())
    }
}

impl Base {
    pub fn name(&self) -> String {
        format!("{}/{}", self.remote, self.branch)
    }
}

impl Project {
    pub fn path(&self) -> String {
        format!("{PROJECTS}/{}", segment(&self.id))
    }
}

impl Checkout {
    pub async fn load(machine: &Machine) -> Result<Vec<Self>> {
        let rows: Vec<Record> = machine.read(PROJECTS).await?;
        let sessions = if rows.iter().any(|row| row.imported()) {
            machine
                .read::<Vec<Session>>("/v1/sessions")
                .await
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        Ok(Self::active(machine, rows, sessions))
    }

    pub fn active(machine: &Machine, rows: Vec<Record>, sessions: Vec<Session>) -> Vec<Self> {
        let active: HashSet<_> = sessions
            .into_iter()
            .map(|s| s.project_id.to_ascii_lowercase())
            .collect();
        let mut seen = HashSet::new();
        let mut duplicate = HashSet::new();
        for row in &rows {
            let id = row.project.id.to_ascii_lowercase();
            if !seen.insert(id.clone()) {
                duplicate.insert(id);
            }
        }
        rows.into_iter()
            .filter(|row| {
                let id = row.project.id.to_ascii_lowercase();
                !duplicate.contains(&id) && (!row.imported() || active.contains(&id))
            })
            .filter_map(|row| row.on(machine))
            .collect()
    }

    pub fn route(&self) -> String {
        checkout_route(self.machine.id(), &self.project.id)
    }

    pub fn description(&self) -> String {
        format!("{} · {}", self.machine.name(), self.location.folder_path)
    }

    pub fn unchanged(&self, projects: &[Self]) -> bool {
        projects.iter().any(|updated| {
            self.machine.same_route(&updated.machine)
                && self.project == updated.project
                && self.location == updated.location
        })
    }

    pub fn verified_update(&self, result: Record) -> Result<Self> {
        let updated = result.on(&self.machine).context("Project unavailable")?;
        ensure!(
            self.location == updated.location
                && self.project.id == updated.project.id
                && self.project.created_at == updated.project.created_at
                && self.project.repo_key == updated.project.repo_key,
            "Project changed"
        );
        Ok(updated)
    }
}

pub(super) fn checkout_route(machine: &str, project: &str) -> String {
    format!("project|{machine}|{}", project.to_ascii_uppercase())
}

impl Record {
    fn imported(&self) -> bool {
        self.project.origin.as_deref() == Some("imported")
    }

    fn on(mut self, machine: &Machine) -> Option<Checkout> {
        if self.is_bot || self.is_scratch || !routes::valid_id(&self.project.id) {
            return None;
        }
        let mut local = self
            .locations
            .into_iter()
            .filter(|l| l.server_id == machine.id());
        let location = local.next()?;
        if local.next().is_some()
            || !location.project_id.eq_ignore_ascii_case(&self.project.id)
            || location.id.trim().is_empty()
            || location.folder_path.trim().is_empty()
            || location.folder_path.contains(char::is_control)
        {
            return None;
        }
        self.project.repo_key = self.project.repo_key.filter(|key| !key.trim().is_empty());
        Some(Checkout {
            machine: machine.clone(),
            project: self.project,
            location,
        })
    }
}
