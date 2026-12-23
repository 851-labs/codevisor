use super::*;
use anyhow::{Context as _, ensure};

const CLONE_SETTINGS: &str = "/v1/projects/clone-settings";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Project {
    id: String,
    name: String,
    locations: Vec<Location>,
    repo_key: Option<String>,
    repo_url: Option<String>,
    worktree_base: Option<Branch>,
    default_run_location: Option<String>,
    #[serde(default)]
    is_scratch: bool,
    #[serde(default)]
    is_bot: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Location {
    folder_path: String,
    #[serde(default)]
    is_git_repository: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Branch {
    remote: String,
    branch: String,
    #[serde(default)]
    is_default: bool,
}
impl Branch {
    fn name(&self) -> String {
        format!("{}/{}", self.remote, self.branch)
    }
    fn base(&self) -> Value {
        json!({"remote":self.remote,"branch":self.branch})
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloneSettings {
    base_folder: String,
    default_base_folder: String,
}

struct Projects {
    projects: Vec<Project>,
    settings: Option<CloneSettings>,
}
struct Detail {
    project: Project,
    branches: Option<Vec<Branch>>,
}

pub(super) async fn load(client: &Client, id: Option<&String>) -> Result<Box<dyn Screen>> {
    let mut projects: Vec<Project> = client.get("/v1/projects").await?;
    projects.retain(|p| !p.is_scratch && !p.is_bot);
    if let Some(id) = id {
        let project = projects
            .into_iter()
            .find(|p| p.id.eq_ignore_ascii_case(id))
            .context("Project unavailable")?;
        let branches = if project.git() {
            client
                .get(&format!("{}/git/branches", project.path()))
                .await
                .ok()
        } else {
            None
        };
        return Ok(Box::new(Detail { project, branches }));
    }
    projects.sort_by_cached_key(|p| p.name.to_lowercase());
    let settings = client.get(CLONE_SETTINGS).await.ok();
    Ok(Box::new(Projects { projects, settings }))
}

impl Project {
    fn git(&self) -> bool {
        self.locations.iter().any(|l| l.is_git_repository)
    }
    fn path(&self) -> String {
        format!("/v1/projects/{}", segment(&self.id))
    }
    fn summary(&self) -> String {
        self.repo_key
            .clone()
            .or_else(|| self.locations.first().map(|l| l.folder_path.clone()))
            .unwrap_or_default()
    }

    fn delete(&self, files: bool) -> Action {
        let title = format!("Delete “{}”?", self.name);
        let detail = "This removes the project, its chats and its worktrees from this machine.";
        if !files {
            return Call::Delete(self.path())
                .returning(SettingsTab::Projects)
                .confirm(
                    title,
                    format!("{detail} The original project folder is kept."),
                    "Delete Project",
                );
        }
        let path = format!("{}?deleteFiles=true", self.path());
        let name = self.name.clone();
        let folders = self
            .locations
            .iter()
            .map(|l| l.folder_path.clone())
            .collect::<Vec<_>>()
            .join("\n");
        Action::edit(move || {
            let expected = name.clone();
            let target = path.clone();
            Form::new("Delete Project and Files", "Continue", move |v| {
                ensure!(v.raw("name") == expected, "The name does not match.");
                Ok(Call::Delete(target.clone())
                    .returning(SettingsTab::Projects)
                    .confirm(
                        format!("Delete “{expected}” and its files?"),
                        "Files, chats, and worktrees will be removed. This can’t be undone.",
                        "Delete Project and Files",
                    ))
            })
            .note(format!(
                "{detail} It also deletes files in the project folder.\n{folders}"
            ))
            .field(Field::new("name", format!("Type “{name}” to confirm")).required())
        })
    }
}

impl Screen for Projects {
    fn body(&self, ui: &Ui) -> Div {
        let mut rows: Vec<_> = self
            .projects
            .iter()
            .filter(|p| ui.matches(&p.name) || ui.matches(&p.summary()))
            .map(|p| {
                ui.link(
                    p.id.clone(),
                    p.name.clone(),
                    p.summary(),
                    Action::go(Page::Project(p.id.clone())),
                )
            })
            .collect();
        if rows.is_empty() {
            rows.push(ui.empty("No Projects"));
        }
        let add = ui
            .actions()
            .child(ui.button("clone", "Clone Repository…", Action::edit(|| create(true))))
            .child(
                ui.button("folder", "Add Project…", Action::edit(|| create(false)))
                    .primary(),
            );
        let location = match &self.settings {
            Some(settings) => settings.row(ui),
            None => ui.line("Clone location unavailable", "").child(ui.button(
                "retry-location",
                "Retry",
                Action::new(SettingsPane::refresh),
            )),
        };
        ui.stack().child(add).when(self.projects.len()>6,|c|c.child(ui.search()))
            .child(ui.section("",rows)).child(ui.section("Clone Location",vec![location])
            .child(ui.note("When you start a chat in a project this machine doesn’t have yet, Codevisor clones it here. If the project lives under your home folder on another machine, the same path is used when it’s free.")))
    }
}

impl CloneSettings {
    fn row(&self, ui: &Ui) -> Div {
        let path = self.base_folder.clone();
        let default = self.default_base_folder.clone();
        let change = Action::edit(move || {
            Form::new("Clone Location", "Save", |v| {
                Ok(Call::Put(
                    CLONE_SETTINGS.into(),
                    json!({"baseFolder":v.optional("path")}),
                )
                .save())
            })
            .field(
                Field::new("path", "Clone folder")
                    .initial(path.clone())
                    .hint(default.clone()),
            )
        });
        let reset = Call::Put(CLONE_SETTINGS.into(), json!({"baseFolder":null})).save();
        ui.line("Clone folder", self.base_folder.clone())
            .child(ui.button("change", "Change…", change))
            .when(self.base_folder != self.default_base_folder, |r| {
                r.child(ui.button("reset", "Reset", reset))
            })
    }
}

fn create(clone: bool) -> Form {
    let (title, label, submit) = if clone {
        ("Clone Repository", "Repository URL", "Clone")
    } else {
        ("Add Project", "Folder path on this machine", "Add Project")
    };
    Form::new(title, submit, move |v| {
        let (path, mut body) = if clone {
            let url = v.text("source");
            if let Ok(parsed) = url::Url::parse(url) {
                ensure!(
                    parsed.password().is_none()
                        && (parsed.scheme() == "ssh" || parsed.username().is_empty())
                        && parsed.query().is_none(),
                    "Use a repository URL without credentials or query parameters."
                );
            }
            ("/v1/projects/from-git", json!({"url":url}))
        } else {
            ("/v1/projects", json!({"folderPath":v.text("source")}))
        };
        if let Some(name) = v.optional("name") {
            body["name"] = json!(name);
        }
        Ok(
            Call::Post(path.into(), body).then(|pane, project: Project, cx| {
                pane.show_project(project.id, cx);
                pane.changed(cx);
            }),
        )
    })
    .field(Field::new("source", label).required())
    .field(Field::new("name", "Project name").hint("Optional"))
}

fn public_repo(url: &str) -> String {
    if let Ok(mut parsed) = url::Url::parse(url) {
        let _ = parsed.set_password(None);
        let _ = parsed.set_username("");
        parsed.set_query(None);
        parsed.set_fragment(None);
        return parsed.into();
    }
    url.rsplit('@')
        .next()
        .unwrap_or_default()
        .split(['?', '#'])
        .next()
        .unwrap_or_default()
        .to_owned()
}

impl Screen for Detail {
    fn title(&self) -> Option<&str> {
        Some(&self.project.name)
    }
    fn body(&self, ui: &Ui) -> Div {
        let p = &self.project;
        let name = p.name.clone();
        let path = p.path();
        let rename = Action::edit(move || {
            let target = path.clone();
            Form::new("Rename Project", "Save", move |v| {
                Ok(Call::Patch(target.clone(), json!({"name":v.text("name")})).save())
            })
            .field(Field::new("name", "Name").initial(name.clone()).required())
        });
        let mut rows =
            vec![
                ui.line(p.name.clone(), "")
                    .child(ui.button("rename", "Rename…", rename)),
            ];
        if let Some(repo) = p.repo_url.as_ref().or(p.repo_key.as_ref()) {
            rows.push(ui.line("Repository", public_repo(repo)));
        }
        if p.git() {
            rows.push(self.branches(ui));
            let worktree = p.default_run_location.as_deref() == Some("newWorktree");
            let options = [
                ("Project directory", "projectDirectory"),
                ("New worktree", "newWorktree"),
            ];
            let items = options
                .iter()
                .enumerate()
                .map(|(i, (title, id))| {
                    (
                        (*title).to_owned(),
                        i == usize::from(worktree),
                        Call::Patch(p.path(), json!({"defaultRunLocation":id})).save(),
                    )
                })
                .collect();
            rows.push(ui.line("Run new chats in", "").child(ui.menu(
                "run",
                options[usize::from(worktree)].0,
                items,
            )));
        }
        let locations = p
            .locations
            .iter()
            .map(|l| ui.line(l.folder_path.clone(), ""))
            .collect();
        ui.stack()
            .child(ui.section("", rows))
            .when(!p.locations.is_empty(), |c| {
                c.child(ui.section("Location", locations))
            })
            .child(
                ui.actions()
                    .child(
                        ui.button("delete", "Delete Project…", p.delete(false))
                            .ghost()
                            .text_color(ui.cx.theme().danger),
                    )
                    .when(!p.locations.is_empty(), |r| {
                        r.child(
                            ui.button("erase", "Delete Project and Files…", p.delete(true))
                                .danger(),
                        )
                    }),
            )
    }
}

impl Detail {
    fn branches(&self, ui: &Ui) -> Div {
        let p = &self.project;
        let Some(branches) = &self.branches else {
            return ui
                .line("Base branch", "Couldn’t load branches.")
                .child(ui.button(
                    "retry-branches",
                    "Retry",
                    Action::new(SettingsPane::refresh),
                ));
        };
        let current = p.worktree_base.as_ref().map(Branch::name);
        let mut items = vec![(
            "Default".into(),
            current.is_none(),
            Call::Patch(p.path(), json!({"worktreeBase":null})).save(),
        )];
        items.extend(branches.iter().map(|b| {
            let name = b.name();
            let title = if b.is_default {
                format!("{name} (Default)")
            } else {
                name.clone()
            };
            (
                title,
                current.as_ref() == Some(&name),
                Call::Patch(p.path(), json!({"worktreeBase":b.base()})).save(),
            )
        }));
        ui.line(
            "Base branch",
            "New worktrees start from the latest commit on this branch.",
        )
        .child(ui.menu("branch", current.unwrap_or_else(|| "Default".into()), items))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn branch_names_preserve_nested_paths_and_only_write_base_fields() {
        let branch: Branch = serde_json::from_value(
            json!({"remote":"upstream","branch":"team/task","isDefault":true}),
        )
        .unwrap();
        assert_eq!(branch.name(), "upstream/team/task");
        assert_eq!(
            branch.base(),
            json!({"remote":"upstream","branch":"team/task"})
        );
    }
    #[test]
    fn repository_display_omits_secrets() {
        assert_eq!(
            public_repo("https://user:pass@host/owner/repo?token=secret#frag"),
            "https://host/owner/repo"
        );
    }
}
