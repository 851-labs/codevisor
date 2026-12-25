use super::*;
use anyhow::{Context as _, ensure};
use desktop_core::navigation::{DefaultChange, WorktreeBase};
use desktop_ui::project_defaults::{Edit, Member};
use model::Base;
use std::collections::BTreeMap;

#[derive(Clone)]
pub(super) enum Change {
    Base(Option<Base>),
    RunLocation(&'static str),
    Rename { index: usize, name: String },
    Delete { index: Option<usize>, files: bool },
}

enum Outcome {
    Saved,
    Stale(String),
    Failed {
        machine: String,
        completed: usize,
        total: usize,
    },
}

impl Change {
    pub fn action(self, group: &Arc<Group>) -> Action {
        let scope = Arc::downgrade(group);
        Action::new(move |pane, cx| {
            let Some(group) = scope.upgrade().filter(|_| pane.loading.is_none()) else {
                return;
            };
            let change = self.clone();
            let deleting = matches!(change, Self::Delete { .. });
            let edit = change.shared_edit(&group);
            pane.run(
                cx,
                async move { Ok(change.apply(&group).await) },
                move |pane, outcome, cx| {
                    if matches!(outcome, Outcome::Saved)
                        && let Some(edit) = edit
                    {
                        edit.submit(cx);
                    }
                    outcome.finish(pane, deleting, cx)
                },
            );
        })
    }

    fn shared_edit(&self, group: &Group) -> Option<Edit> {
        let change = match self {
            Self::Base(base) => {
                DefaultChange::WorktreeBase(base.as_ref().map(|base| WorktreeBase {
                    remote: base.remote.clone(),
                    branch: base.branch.clone(),
                }))
            }
            Self::RunLocation(key) => DefaultChange::DefaultRunLocation((*key).into()),
            _ => return None,
        };
        let members = group
            .git()
            .map(|checkout| {
                Some(Member {
                    connection: checkout.machine.connection(),
                    project: checkout.project.id.clone(),
                    repository: checkout.project.repo_key.clone()?,
                    folder: checkout.location.id.clone(),
                    path: checkout.location.folder_path.clone(),
                })
            })
            .collect::<Option<Vec<_>>>()?;
        (!members.is_empty()).then_some(Edit::Saved {
            members,
            changes: vec![change],
        })
    }

    fn includes(&self, index: usize, checkout: &Checkout) -> bool {
        match self {
            Self::Base(_) | Self::RunLocation(_) => checkout.location.is_git_repository,
            Self::Rename {
                index: selected, ..
            } => *selected == index,
            Self::Delete {
                index: selected, ..
            } => selected.is_none_or(|i| i == index),
        }
    }

    fn needed(&self, checkout: &Checkout) -> bool {
        match self {
            Self::Base(base) => checkout.project.worktree_base != *base,
            Self::RunLocation(location) => {
                checkout.project.default_run_location.as_deref() != Some(*location)
            }
            Self::Rename { name, .. } => checkout.project.name != *name,
            Self::Delete { .. } => true,
        }
    }

    fn targets<'a>(&self, group: &'a Group) -> Vec<&'a Checkout> {
        group
            .members
            .iter()
            .enumerate()
            .filter(|(index, checkout)| self.includes(*index, checkout))
            .map(|(_, checkout)| checkout)
            .collect()
    }

    async fn apply(&self, group: &Group) -> Outcome {
        let mut targets = self.targets(group);
        if targets.len() > 1
            && let Err(machine) = preflight(&targets).await
        {
            return Outcome::Stale(machine);
        }
        targets.retain(|checkout| self.needed(checkout));
        for (completed, checkout) in targets.iter().enumerate() {
            let current = checked_projects(&checkout.machine)
                .await
                .is_ok_and(|rows| checkout.unchanged(&rows));
            if !current && completed == 0 {
                return Outcome::Stale(checkout.machine.name().to_owned());
            }
            if !current || self.send(checkout).await.is_err() {
                return Outcome::Failed {
                    machine: checkout.machine.name().to_owned(),
                    completed,
                    total: targets.len(),
                };
            }
        }
        Outcome::Saved
    }

    async fn send(&self, checkout: &Checkout) -> Result<()> {
        let call = self.request(checkout);
        if matches!(self, Self::Delete { .. }) {
            return checkout.machine.send::<()>(call).await;
        }
        let result = checkout.machine.send(call).await?;
        let saved = checkout.verified_update(result)?;
        ensure!(!self.needed(&saved), "Change was not saved");
        Ok(())
    }

    fn request(&self, checkout: &Checkout) -> Call {
        let mut path = checkout.project.path();
        let body = match self {
            Self::Base(base) => json!({"worktreeBase": base}),
            Self::RunLocation(location) => json!({"defaultRunLocation": location}),
            Self::Rename { name, .. } => json!({"name": name}),
            Self::Delete { files, .. } => {
                if *files {
                    path.push_str("?deleteFiles=true");
                }
                return Call::Delete(path);
            }
        };
        Call::Patch(path, body)
    }

    pub fn delete(group: &Arc<Group>, index: Option<usize>, files: bool) -> Action {
        let change = Self::Delete { index, files };
        let targets = change.targets(group);
        let name = targets[0].project.name.clone();
        let locations = targets
            .iter()
            .map(|c| c.description())
            .collect::<Vec<_>>()
            .join("\n");
        let detail = format!(
            "This removes the project, its chats and its worktrees from the following locations.\n\n{locations}"
        );
        let action = change.action(group);
        if !files {
            return action.confirm(
                format!("Delete “{name}”?"),
                format!("{detail}\n\nThe original project folders are kept."),
                "Delete Project",
            );
        }

        let title = "Delete Project and Files";
        let confirm = action.confirm(
            format!("Delete “{name}” and its files?"),
            format!(
                "{detail}\n\nFiles in these folders will also be deleted. This can’t be undone."
            ),
            title,
        );
        Action::edit(move || {
            let expected = name.clone();
            let submit = confirm.clone();
            Form::new(title, "Continue", move |values| {
                ensure!(values.raw("name") == expected, "The name does not match.");
                Ok(submit.clone())
            })
            .note(format!(
                "{detail}\n\nThis also deletes files in these folders."
            ))
            .field(Field::new("name", format!("Type “{name}” to confirm")).required())
        })
    }

    pub fn rename(group: &Arc<Group>, index: usize) -> Action {
        let scope = Arc::downgrade(group);
        let checkout = &group.members[index];
        let name = checkout.project.name.clone();
        let location = checkout.description();
        Action::edit(move || {
            let scope = scope.clone();
            Form::new("Rename Project", "Save", move |values| {
                let group = scope
                    .upgrade()
                    .context("This project changed. Refresh and try again.")?;
                let name = values.text("name").to_owned();
                Ok(Self::Rename { index, name }.action(&group))
            })
            .note(location.clone())
            .field(Field::new("name", "Name").initial(name.clone()).required())
        })
    }
}

async fn checked_projects(machine: &Machine) -> Result<Vec<Checkout>> {
    machine.verify().await?;
    Checkout::load(machine).await
}

async fn preflight(targets: &[&Checkout]) -> std::result::Result<(), String> {
    let mut machines = BTreeMap::new();
    for checkout in targets {
        machines
            .entry(checkout.machine.id())
            .or_insert(&checkout.machine);
    }
    let jobs = machines.into_values().cloned().map(|machine| async move {
        let projects = checked_projects(&machine).await;
        (machine, projects)
    });
    let results = parallel(jobs.collect())
        .await
        .map_err(|_| "a machine".to_owned())?;
    for (machine, result) in results {
        let matches = result.is_ok_and(|fresh| {
            targets
                .iter()
                .filter(|c| c.machine.id() == machine.id())
                .all(|c| c.unchanged(&fresh))
        });
        if !matches {
            return Err(machine.name().to_owned());
        }
    }
    Ok(())
}

impl Outcome {
    fn finish(self, pane: &mut SettingsPane, deleting: bool, cx: &mut Context<SettingsPane>) {
        match self {
            Self::Saved if deleting => {
                pane.history.forget_current();
                pane.show(SettingsTab::Projects, cx);
                pane.changed(cx);
            }
            Self::Saved => pane.saved(cx),
            Self::Stale(machine) => {
                pane.reset_page();
                pane.reload(cx);
                pane.error = Some(format!(
                    "Couldn’t verify the project on {machine}. Nothing was changed. Review the refreshed locations and try again."
                ));
            }
            Self::Failed {
                machine,
                completed,
                total,
            } => {
                pane.reset_page();
                pane.saved(cx);
                pane.error = Some(format!(
                    "Couldn’t confirm the change on {machine}. Confirmed {completed} of {total} changes. Check the refreshed locations before trying again."
                ));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::projects::tests::{active, project};

    fn group(routes: &ProjectRoutes) -> Group {
        let repo = Some("example.test/org/repo");
        let mut plain = project("local", "plain", repo);
        plain["locations"][0]["isGitRepository"] = json!(false);
        let mut local = project("local", "app", repo);
        local["worktreeBase"] = json!({"remote":"upstream","branch":"release/v2"});
        let mut rows = active(&Machine::fixture(routes, "local"), vec![plain, local]);
        rows.extend(active(
            &Machine::fixture(routes, "peer"),
            vec![project("peer", "app", repo)],
        ));
        Group::by_repository(rows).pop().unwrap()
    }

    #[test]
    fn matching_git_checkouts_and_plain_folders_are_skipped_when_aligning_a_group() {
        let routes = ProjectRoutes::default();
        let group = group(&routes);
        let align = Change::Base(Some(group.current_base()));
        let pending: Vec<_> = align
            .targets(&group)
            .into_iter()
            .filter(|c| align.needed(c))
            .collect();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].machine.id(), "peer");
        let Call::Patch(path, body) = align.request(pending[0]) else {
            panic!()
        };
        assert_eq!(path, "/v1/projects/app");
        assert_eq!(
            body,
            json!({"worktreeBase":{"remote":"upstream","branch":"release/v2"}})
        );
        let run = Change::RunLocation("newWorktree");
        assert_eq!(
            run.targets(&group)
                .iter()
                .map(|c| c.route())
                .collect::<Vec<_>>(),
            ["project|local|APP", "project|peer|APP"]
        );
    }

    #[test]
    fn checkout_deletion_never_includes_the_other_machine_with_the_same_project_id() {
        let routes = ProjectRoutes::default();
        let group = group(&routes);
        let peer = group
            .members
            .iter()
            .position(|c| !c.machine.current())
            .unwrap();
        let remove = Change::Delete {
            index: Some(peer),
            files: false,
        };
        let targets = remove.targets(&group);
        assert_eq!(targets.len(), 1);
        assert_eq!(targets[0].machine.id(), "peer");
        let Call::Delete(path) = remove.request(targets[0]) else {
            panic!()
        };
        assert_eq!(path, "/v1/projects/app");
        let erase = Change::Delete {
            index: None,
            files: true,
        };
        let targets = erase.targets(&group);
        assert_eq!(targets.len(), 3);
        for target in targets {
            let Call::Delete(path) = erase.request(target) else {
                panic!()
            };
            assert!(path.ends_with("?deleteFiles=true"));
        }
    }
}
