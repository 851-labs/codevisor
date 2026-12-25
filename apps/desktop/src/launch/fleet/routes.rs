use super::{Client, Destination, Machine, Target};
use anyhow::{Context, Result, ensure};
use desktop_core::{
    navigation::{Navigation, Project},
    sync,
};
use desktop_projects::{FolderSource, MissingCheckout, Selection};

#[derive(Clone)]
pub(crate) struct Route {
    pub machine: Machine,
    pub scope: String,
    pub client: Client,
    pub device: Option<String>,
}

impl Route {
    pub(in crate::launch) fn identity(&self) -> Option<Destination> {
        Some(Destination {
            server: self.machine.id.clone(),
            scope: Some(self.scope.clone()),
            instance: self.client.machine_scope(&self.machine)?,
            runner: self.client.is_runner(),
            name: self.machine.name.clone(),
        })
    }

    pub(super) fn matches(&self, destination: &Destination) -> bool {
        self.machine.id == destination.server
            && self.client.is_runner() == destination.runner
            && destination.scope.as_ref().is_none_or(|s| s == &self.scope)
            && !destination.instance.trim().is_empty()
            && self.client.machine_scope(&self.machine).as_ref() == Some(&destination.instance)
    }

    pub async fn verify(&self) -> Result<()> {
        sync::verify_machine(self.client.clone(), &self.machine).await
    }

    pub async fn navigation(&self) -> Result<Navigation> {
        sync::verified_navigation(self.client.clone(), &self.machine).await
    }

    pub fn choice(&self) -> (String, String, Client) {
        (
            self.machine.id.clone(),
            self.machine.name.clone(),
            self.client.clone(),
        )
    }
}

fn member<'a>(nav: &'a Navigation, server: &str, key: &str) -> Result<Option<&'a Project>> {
    if key.trim().is_empty() {
        return Ok(None);
    }
    let mut members = nav.projects.iter().filter(|project| {
        !project.is_bot
            && !project.is_scratch
            && project.repo_key.as_deref() == Some(key)
            && project
                .locations
                .iter()
                .any(|loc| loc.server_id == server && !loc.folder_path.trim().is_empty())
    });
    let first = members.next();
    ensure!(
        members.next().is_none(),
        "This repository has multiple checkouts. Choose the project on the destination machine."
    );
    Ok(first)
}

fn destination(
    mut missing: MissingCheckout,
    machine: &str,
    instance: Option<&str>,
    nav: &Navigation,
) -> Result<Target> {
    let project = if let Some(source) = &missing.source {
        ensure!(
            missing.repo_key.is_empty(),
            "Choose the source folder again."
        );
        if source.on_machine(machine) {
            Some(
                instance
                    .and_then(|id| source.original(nav, machine, id))
                    .context("The original project changed. Choose the folder again.")?,
            )
        } else {
            None
        }
    } else {
        member(nav, machine, &missing.repo_key)?
    };
    if let Some(project) = project {
        return Ok(Target::Pending(Selection {
            id: project.id.clone(),
            name: project.name.clone(),
            new_worktree: missing.new_worktree,
        }));
    }
    missing.machine_id = machine.to_owned();
    Ok(Target::Missing(missing))
}

pub(super) async fn retarget(from: Option<Route>, to: Route, target: Target) -> Result<Target> {
    let missing = match target {
        Target::Missing(missing) => missing,
        Target::Project(selection, _) | Target::Pending(selection) => {
            let Some(from) = from else {
                ensure!(
                    !to.client.is_runner(),
                    "Reconnect the original project before choosing a sandbox."
                );
                to.verify().await?;
                return Ok(Target::Missing(MissingCheckout {
                    machine_id: to.machine.id,
                    source: None,
                    repo_key: String::new(),
                    name: selection.name,
                    new_worktree: selection.new_worktree,
                }));
            };
            let nav = from.navigation().await?;
            let project = nav
                .project(&selection.id)
                .filter(|project| !project.is_scratch && !project.is_bot);
            let source = project
                .filter(|_| !from.client.is_runner())
                .and_then(|project| {
                    let instance = from.client.machine_scope(&from.machine)?;
                    FolderSource::from_navigation(project, &from.machine.id, &instance)
                });
            MissingCheckout {
                machine_id: from.machine.id,
                source,
                repo_key: project.and_then(|p| p.repo_key.clone()).unwrap_or_default(),
                name: selection.name,
                new_worktree: selection.new_worktree,
            }
        }
        Target::Scratch => {
            to.verify().await?;
            return Ok(Target::Scratch);
        }
        Target::Pane(_) => anyhow::bail!("A side chat must stay in its workspace."),
    };
    let nav = to
        .navigation()
        .await
        .context("Couldn’t load projects on the destination machine.")?;
    let target = destination(
        missing,
        &to.machine.id,
        to.client.machine_scope(&to.machine).as_deref(),
        &nav,
    )?;
    if to.client.is_runner() {
        ensure!(
            matches!(target, Target::Pending(_)),
            "This sandbox has a different project. Choose its workspace or a different machine."
        );
        return crate::launch::runner::project(&nav.projects, &to.machine.id);
    }
    Ok(target)
}

pub(super) fn same(a: &[Route], b: &[Route]) -> bool {
    a.len() == b.len()
        && a.iter().zip(b).all(|(a, b)| {
            a.client.connection_id() == b.client.connection_id()
                && a.device == b.device
                && a.scope == b.scope
                && a.machine.id == b.machine.id
                && a.machine.machine_id == b.machine.machine_id
                && a.machine.name == b.machine.name
        })
}

pub(super) fn unique<'a>(routes: &'a [Route], server: &str) -> Option<&'a Route> {
    let mut matches = routes
        .iter()
        .filter(|route| route.machine.id.eq_ignore_ascii_case(server));
    let first = matches.next()?;
    (first.machine.id == server
        && matches.next().is_none()
        && !routes.iter().any(|r| {
            r.machine.id != server && first.client.connection_id() == r.client.connection_id()
        }))
    .then_some(first)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn project(id: &str, key: Option<&str>, machine: &str) -> Project {
        serde_json::from_value(json!({
            "id":id, "name":"Example", "repoKey":key,
            "locations":[{"serverId":machine,"folderPath":"/work"}],
        }))
        .unwrap()
    }

    fn missing(key: &str) -> MissingCheckout {
        MissingCheckout {
            machine_id: "a".into(),
            source: None,
            repo_key: key.into(),
            name: "Example".into(),
            new_worktree: true,
        }
    }

    #[test]
    fn machine_switch_uses_the_destinations_real_checkout_and_keeps_the_run_location() {
        let nav = Navigation {
            projects: vec![
                project("other", Some("other"), "b"),
                project("matched", Some("repo"), "b"),
            ],
            ..Navigation::default()
        };
        let target = destination(missing("repo"), "b", None, &nav).unwrap();
        assert_eq!(target.selection().unwrap().id, "matched");
        assert!(target.selection().unwrap().new_worktree);
        assert!(target.pending());
    }

    #[test]
    fn a_missing_checkout_or_unkeyed_folder_is_never_replaced_by_a_same_named_project_or_scratch() {
        let mut nav = Navigation {
            projects: vec![
                project("same", None, "b"),
                project("wrong", Some("repo"), "a"),
            ],
            ..Navigation::default()
        };
        for key in ["", "repo"] {
            let target = destination(missing(key), "b", None, &nav).unwrap();
            let missing = target.missing().unwrap();
            assert_eq!(missing.machine_id, "b");
            assert_eq!(missing.repo_key, key);
        }
        nav.projects.extend([
            project("one", Some("repo"), "b"),
            project("two", Some("repo"), "b"),
        ]);
        assert!(destination(missing("repo"), "b", None, &nav).is_err());
    }

    fn route(server: &str, instance: &str) -> Route {
        Route {
            machine: serde_json::from_value(json!({"id":server,"machineId":instance,"name":"Mac","version":"1","platform":"darwin"})).unwrap(),
            scope: format!("{server}/{instance}"),
            client:Client::new("http://127.0.0.1:22345",None).unwrap(), device:None,
        }
    }

    #[test]
    fn unpublished_folders_restore_only_the_original_installation_project_and_path() {
        let mut source = Navigation {
            projects: vec![project("folder", None, "a")],
            ..Navigation::default()
        };
        let mut choice = missing("");
        assert!(!choice.can_setup());
        choice.source = FolderSource::from_navigation(&source.projects[0], "a", "install");
        let peer = Navigation {
            projects: vec![project("folder", None, "b")],
            ..Navigation::default()
        };
        let target = destination(choice, "b", Some("peer"), &peer).unwrap();
        let missing = target.missing().unwrap().clone();
        assert!(missing.can_setup());
        let restored = serde_json::from_slice(&serde_json::to_vec(&missing).unwrap()).unwrap();
        assert_eq!(missing, restored);
        assert!(destination(missing.clone(), "a", Some("other"), &source).is_err());
        assert!(destination(missing.clone(), "a", None, &source).is_err());
        source.projects[0].repo_key = Some("git/new".into());
        let original = destination(restored, "a", Some("install"), &source).unwrap();
        assert_eq!(original.selection().unwrap().id, "folder");
        source.projects[0].locations[0].folder_path = "/another".into();
        assert!(destination(missing, "a", Some("install"), &source).is_err());
    }

    #[test]
    fn only_a_single_ordinary_project_folder_can_start_new_git_setup() {
        let eligible = |p: &Project| FolderSource::from_navigation(p, "a", "original").is_some();
        let mut item = project("site", None, "a");
        assert!(eligible(&item));
        item.is_bot = true;
        assert!(!eligible(&item));
        item.is_bot = false;
        item.is_scratch = true;
        assert!(!eligible(&item));
        item.is_scratch = false;
        item.locations.push(item.locations[0].clone());
        assert!(!eligible(&item));
        item.locations.remove(1);
        for invalid in ["", "/", "project", "/root/../escape", "/bad\nname"] {
            item.locations[0].folder_path = invalid.into();
            assert!(!eligible(&item));
        }
        assert!(!eligible(&project("other", None, "b")));
        assert!(!eligible(&project("git", Some("repo"), "a")));
    }

    #[test]
    fn reconnect_requires_a_unique_destination_and_the_saved_instance() {
        let a = route("a", "old");
        let saved = a.identity().unwrap();
        let replacement = route("a", "new");
        assert!(!replacement.matches(&saved));
        assert!(route("a", "old").matches(&saved));
        let mut other_account = a.clone();
        other_account.scope = "another account".into();
        assert!(!other_account.matches(&saved));
        let mut legacy = saved.clone();
        legacy.scope = None;
        assert!(a.matches(&legacy));
        assert!(!replacement.matches(&legacy));
        assert!(unique(&[a.clone(), replacement], "a").is_none());
        let mut alias = a.clone();
        alias.machine.id = "b".into();
        assert!(unique(&[a.clone(), alias], "a").is_none());
        assert!(unique(&[a], "unknown").is_none());
    }
}
