use super::{ReadySandbox, Route, Start};
use crate::launch::{Catalog, Target};
use anyhow::{Context, Result, ensure};
use desktop_core::navigation::Project;
use desktop_projects::{ProjectDirectory, Selection};
use serde_json::Value;

pub(in crate::launch) struct Guest {
    pub ready: ReadySandbox,
    pub model: Option<(String, String)>,
}

impl Guest {
    pub(super) fn bind(self, mut request: Start, route: &Route) -> Result<Start> {
        ensure!(
            route.device.as_ref() == Some(&self.ready.device_id) && route.client.is_relayed(),
            "The sandbox connection changed."
        );
        request.client = route.client.clone();
        request.machine.clone_from(&route.machine.id);
        request.guest = Some(self);
        Ok(request)
    }

    pub(in crate::launch) async fn destination(&self, request: &Start) -> Result<Target> {
        let info: Value = request.client.get("/v1/info").await?;
        ensure!(
            info["id"].as_str() == Some(request.machine.as_str())
                && info["cloudDeviceId"].as_str() == Some(self.ready.device_id.as_str()),
            "The sandbox device changed."
        );
        let projects: Vec<Project> = request.client.get("/v1/projects").await?;
        let (selection, directory) =
            remote_project(&projects, &request.machine, &self.ready.remote_project_id)?;
        if !request.chat.ids.created() {
            let model = self
                .model
                .as_ref()
                .context("Choose a model before starting the sandbox.")?;
            let catalog = Catalog::load(&request.client, Some(&directory.path)).await?;
            ensure!(
                catalog.find(model).is_some(),
                "The selected model isn’t ready in the sandbox. Check the harness sign-in and retry."
            );
        }
        Ok(Target::Project(selection, directory))
    }
}

fn remote_project(
    projects: &[Project],
    machine: &str,
    id: &str,
) -> Result<(Selection, ProjectDirectory)> {
    let mut matches = projects.iter().filter(|p| p.id.eq_ignore_ascii_case(id));
    let project = matches
        .next()
        .context("The sandbox project isn’t ready yet. Try again.")?;
    ensure!(
        !project.is_bot && matches.next().is_none(),
        "The sandbox project changed."
    );
    let mut locations = project
        .locations
        .iter()
        .filter(|loc| loc.server_id == machine && !loc.folder_path.trim().is_empty());
    let location = locations
        .next()
        .context("The sandbox didn’t return a project folder.")?;
    ensure!(
        locations.next().is_none(),
        "The sandbox returned more than one checkout."
    );
    Ok((
        Selection {
            id: project.id.clone(),
            name: project.name.clone(),
            new_worktree: false,
        },
        ProjectDirectory {
            path: location.folder_path.clone(),
            is_git: false,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sandbox_checkout_is_resolved_only_on_the_claimed_device_and_never_creates_a_worktree() {
        let project:Project=serde_json::from_value(json!({
            "id":"project","name":"p","locations":[
                {"serverId":"other","folderPath":"/wrong"},{"serverId":"guest","folderPath":"/checkout"}
            ]
        })).unwrap();
        let projects = std::slice::from_ref(&project);
        let (selection, folder) = remote_project(projects, "guest", "project").unwrap();
        assert!(!selection.new_worktree);
        assert_eq!(folder.path, "/checkout");
        assert!(remote_project(projects, "guest", "another").is_err());
        assert!(remote_project(projects, "missing", "project").is_err());
        assert!(remote_project(&[project.clone(), project], "guest", "project").is_err());
    }
}
