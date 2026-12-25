use crate::{
    CloudSession, MachineEvent, MachinesPane, Page,
    catalog::cloud_hosted,
    cloud::Consent,
    sandbox::{Sandbox, State, valid_id},
    sandbox_api::Source,
};
use anyhow::Result;
use gpui::Context;
use reqwest::Method;
use serde::Deserialize;
use std::{
    collections::HashMap,
    sync::{Arc, Weak},
};

#[cfg(test)]
mod tests;

#[derive(Clone)]
pub struct CloudArchive(Arc<Record>);

struct Record {
    scope: Weak<()>,
    archived: Sandbox,
    workspace: String,
    name: String,
    project: Option<String>,
}

#[derive(Deserialize)]
struct Projects {
    projects: Vec<Project>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Project {
    id: String,
    machine_id: String,
    name: String,
}

fn title(value: &str) -> Option<String> {
    let text = value.trim();
    (!text.is_empty() && text.len() <= 1024 && !text.contains(char::is_control))
        .then(|| text.to_owned())
}

impl Projects {
    fn names(self) -> HashMap<String, Option<String>> {
        let mut names = HashMap::new();
        for project in self.projects {
            let name = (!project.machine_id.trim().is_empty())
                .then(|| title(&project.name))
                .flatten();
            names
                .entry(project.id)
                .and_modify(|entry| *entry = None)
                .or_insert(name);
        }
        names
    }
}

fn kept(item: &Sandbox) -> bool {
    item.source == Source::Cloud
        && cloud_hosted(&item.provider)
        && item
            .created_on
            .as_deref()
            .is_none_or(|id| id == "codevisor-cloud")
        && item.state == State::Archived
        && item.kept_in_cloud
        && item.agent.is_none()
        && item.agent_id.is_none()
        && valid_id(&item.id)
        && valid_id(&item.project_id)
        && item.workspace_id.as_deref().is_some_and(valid_id)
}

impl CloudSession {
    pub async fn archived_workspaces(&self) -> Result<Vec<CloudArchive>> {
        let records = self.sandboxes().await?;
        let mut projects = HashMap::new();
        if records
            .iter()
            .any(|s| kept(s) && s.project_name.as_deref().and_then(title).is_none())
            && let Ok(response) = self.request(Method::GET, "sandbox-projects").send().await
            && response.status().is_success()
            && let Ok(list) = response.json::<Projects>().await
        {
            projects = list.names();
        }
        Ok(self.collect_archives(records, projects))
    }

    fn collect_archives(
        &self,
        records: Vec<Sandbox>,
        projects: HashMap<String, Option<String>>,
    ) -> Vec<CloudArchive> {
        let mut ids = HashMap::<String, usize>::new();
        let mut workspaces = HashMap::<String, usize>::new();
        for item in &records {
            *ids.entry(item.id.clone()).or_default() += 1;
            if let Some(workspace) = &item.workspace_id {
                *workspaces
                    .entry(workspace.to_ascii_lowercase())
                    .or_default() += 1;
            }
        }
        records
            .into_iter()
            .filter(kept)
            .filter_map(|archived| {
                let workspace = archived.workspace_id.as_ref()?.to_ascii_lowercase();
                if ids[&archived.id] != 1 || workspaces[&workspace] != 1 {
                    return None;
                }
                let name = archived
                    .workspace_name
                    .as_deref()
                    .and_then(title)
                    .or_else(|| title(&archived.name))?;
                let project = archived
                    .project_name
                    .as_deref()
                    .and_then(title)
                    .or_else(|| projects.get(&archived.project_id).cloned().flatten());
                Some(CloudArchive(Arc::new(Record {
                    scope: Arc::downgrade(&self.scope),
                    archived,
                    name,
                    project,
                    workspace,
                })))
            })
            .collect()
    }
}

impl CloudArchive {
    pub fn id(&self) -> &str {
        &self.0.archived.id
    }

    pub fn workspace_id(&self) -> &str {
        &self.0.workspace
    }

    pub fn title(&self) -> &str {
        &self.0.name
    }

    pub fn project(&self) -> Option<&str> {
        self.0.project.as_deref()
    }

    pub fn archived_at(&self) -> &str {
        let item = &self.0.archived;
        item.archived_at.as_deref().unwrap_or(&item.created_at)
    }

    pub fn belongs_to(&self, cloud: &CloudSession) -> bool {
        self.0.scope.ptr_eq(&Arc::downgrade(&cloud.scope))
    }

    pub fn same_archive(&self, other: &Self) -> bool {
        self.0.scope.ptr_eq(&other.0.scope) && self.0.archived.matches_review(&other.0.archived)
    }

    fn resolve(&self, cloud: &CloudSession, items: &[Sandbox]) -> bool {
        self.belongs_to(cloud) && self.0.archived.unique_archive(items)
    }
}

impl Sandbox {
    pub(crate) fn unique_archive(&self, items: &[Self]) -> bool {
        let Some(workspace) = &self.workspace_id else {
            return false;
        };
        let mut matches = items.iter().filter(|s| {
            s.id == self.id
                || (s.source == self.source
                    && s.workspace_id
                        .as_ref()
                        .is_some_and(|id| id.eq_ignore_ascii_case(workspace)))
        });
        matches.next().is_some_and(|s| self.matches_review(s)) && matches.next().is_none()
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Open {
    Review,
    Details,
    Unavailable,
}

impl CloudArchive {
    fn destination(
        &self,
        cloud: Option<&CloudSession>,
        records: &[Sandbox],
        consent: Option<&Consent>,
    ) -> Open {
        if cloud.is_none_or(|session| !self.resolve(session, records)) {
            return Open::Unavailable;
        }
        match consent {
            Some(decision) if decision.agreed => Open::Details,
            Some(_) => Open::Review,
            None => Open::Unavailable,
        }
    }
}

impl MachinesPane {
    pub fn show_archive(&mut self, archive: CloudArchive, cx: &mut Context<Self>) {
        if !self.sandboxes || self.editing() || matches!(self.page, Page::KeyReview(_)) {
            return;
        }
        self.show(Page::Main, cx);
        self.open_archive = Some(archive);
        self.refresh(cx);
    }

    pub(super) fn resolve_archive(&mut self, archive: CloudArchive, cx: &mut Context<Self>) {
        let cloud = self
            .api
            .cloud
            .as_ref()
            .filter(|_| self.data.cloud_connected());
        match archive.destination(cloud, &self.data.sandboxes, self.data.consent.as_ref()) {
            Open::Details => self.open_sandbox(archive.id().to_owned(), cx),
            Open::Review => self.open_archive = Some(archive),
            Open::Unavailable => {
                self.error =
                    Some("Couldn’t verify this archive. Check the current sandbox list.".into());
                cx.emit(MachineEvent::Changed);
            }
        }
    }
}
