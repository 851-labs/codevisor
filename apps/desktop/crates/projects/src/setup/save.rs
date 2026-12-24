use std::collections::BTreeSet;

use anyhow::{Context as _, Result, ensure};
use desktop_core::segment;
use futures_util::future::try_join_all;

use super::{Catalog, Changes, Draft, Project};
use crate::routes::ProjectRoutes;

const CHANGED: &str = "The project changed. Reopen the picker and try again.";

#[derive(Default)]
pub(crate) struct Saved {
    pub confirmed: Vec<Project>,
    pub error: Option<String>,
}

impl Draft {
    pub async fn save(self, routes: ProjectRoutes) -> Result<Saved> {
        if !self.linked.is_empty() {
            self.preflight(&routes).await?;
        }
        let mut saved = Saved::default();
        for project in self.members() {
            let Some(changes) = self.changes_for(project) else {
                continue;
            };
            match changes.save(&routes, project).await {
                Ok(project) => saved.confirmed.push(project),
                Err(err) => {
                    saved.error = Some(err.to_string());
                    break;
                }
            }
        }
        Ok(saved)
    }

    async fn preflight(&self, routes: &ProjectRoutes) -> Result<()> {
        let machines = self
            .members()
            .map(|project| project.machine().context(CHANGED))
            .collect::<Result<BTreeSet<_>>>()?;
        try_join_all(machines.into_iter().map(|machine| async move {
            let catalog = refreshed(routes, machine).await?;
            for original in self.members().filter(|p| p.machine() == Some(machine)) {
                let changes = self.changes_for(original);
                check_original(original, &catalog, changes.as_ref())?;
            }
            Ok::<_, anyhow::Error>(())
        }))
        .await?;
        Ok(())
    }
}

async fn refreshed(routes: &ProjectRoutes, machine: &str) -> Result<Catalog> {
    let client = routes.verified(machine).await?;
    let catalog = Catalog::load_projects(client, machine).await?;
    routes.checked(machine)?;
    Ok(catalog)
}

fn check_original<'a>(
    original: &Project,
    catalog: &'a Catalog,
    changes: Option<&Changes>,
) -> Result<Option<&'a Project>> {
    let current = catalog.project(&original.id).context(CHANGED)?;
    ensure!(
        original.verified_checkout() && original.same_project(current),
        "{CHANGED}"
    );
    if changes.is_some_and(|change| change.applied(original, current)) {
        return Ok(Some(current));
    }
    ensure!(
        original.default_run_location == current.default_run_location
            && original.worktree_base == current.worktree_base,
        "{CHANGED}"
    );
    Ok(None)
}

impl Changes {
    async fn save(&self, routes: &ProjectRoutes, original: &Project) -> Result<Project> {
        let machine = original.machine().context(CHANGED)?;
        let catalog = refreshed(routes, machine).await?;
        if let Some(saved) = check_original(original, &catalog, Some(self))? {
            return Ok(saved.clone());
        }
        let path = format!("/v1/projects/{}", segment(&original.id));
        let client = routes.for_write(machine).await?;
        let response = client.patch::<Project>(&path, self).await?;
        routes.checked(machine)?;
        self.validate(original, response)
    }

    fn applied(&self, original: &Project, project: &Project) -> bool {
        self.worktree_base
            .as_ref()
            .or(original.worktree_base.as_ref())
            == project.worktree_base.as_ref()
            && self.default_run_location.or(original.default_run_location)
                == project.default_run_location
    }

    pub(super) fn validate(&self, original: &Project, mut project: Project) -> Result<Project> {
        project.on_machine(original.machine().context(CHANGED)?);
        ensure!(
            project.verified_checkout() && original.same_project(&project),
            "The server returned a different project."
        );
        ensure!(
            self.applied(original, &project),
            "The project settings were not saved."
        );
        Ok(project)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::setup::Location;
    use serde_json::{Value, json};

    fn row() -> Value {
        json!({
            "id":"app", "name":"App", "createdAt":"2026-01-01",
            "repoKey":"git.example/team/app","repoUrl":"git@git.example:team/app.git",
            "locations":[{"id":"folder","projectId":"app","serverId":"peer",
                          "folderPath":"/src/app","isGitRepository":true}],
            "worktreeBase":{"remote":"origin","branch":"main"}
        })
    }

    fn project(value: Value) -> Project {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn only_the_original_state_can_be_patched_and_a_lost_response_can_be_confirmed_by_reading() {
        let original = project(row());
        let changes = Changes {
            worktree_base: None,
            default_run_location: Some(Location::NewWorktree),
        };
        let mut fresh = Catalog::default();
        fresh.adopt(&original);
        assert!(
            check_original(&original, &fresh, Some(&changes))
                .unwrap()
                .is_none()
        );

        let mut requested = row();
        requested["defaultRunLocation"] = json!("newWorktree");
        fresh.adopt(&project(requested.clone()));
        assert!(
            check_original(&original, &fresh, Some(&changes))
                .unwrap()
                .is_some()
        );
        assert!(check_original(&original, &fresh, None).is_err());
        assert!(changes.validate(&original, project(requested)).is_ok());

        for (field, value) in [
            ("/id", json!("APP")),
            ("/name", json!("Different")),
            ("/createdAt", json!("2026-02-01")),
            ("/repoKey", json!("git.example/team/other")),
            ("/repoUrl", json!("git@git.example:team/other.git")),
            ("/worktreeBase/branch", json!("moved")),
            ("/locations/0/id", json!("replaced")),
            ("/locations/0/projectId", json!("other")),
            ("/locations/0/serverId", json!("elsewhere")),
            ("/locations/0/folderPath", json!("/other")),
            ("/locations/0/isGitRepository", json!(false)),
        ] {
            let mut changed = row();
            *changed.pointer_mut(field).unwrap() = value;
            fresh.adopt(&project(changed.clone()));
            assert!(
                check_original(&original, &fresh, Some(&changes)).is_err(),
                "{field}"
            );
            changed["defaultRunLocation"] = json!("newWorktree");
            assert!(
                changes.validate(&original, project(changed)).is_err(),
                "{field}"
            );
        }
        let mut conflicting = original.clone();
        conflicting.default_run_location = Some(Location::ProjectDirectory);
        fresh.adopt(&conflicting);
        assert!(check_original(&original, &fresh, Some(&changes)).is_err());
    }
}
