mod editor;
mod sync;

use super::*;
use anyhow::ensure;
use gpui_kit_assets::IconName as Glyph;
use std::rc::Rc;

#[derive(Deserialize)]
struct Skills {
    skills: Vec<Skill>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Skill {
    name: String,
    directory_name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    invalid: bool,
    #[serde(default)]
    already_exists: bool,
}
#[derive(Deserialize)]
struct Content {
    content: String,
}

pub(super) async fn load(client: &Client) -> Result<Box<dyn Screen>> {
    Ok(client.get::<Skills>("/v1/skills").await?.screen())
}

impl Skills {
    fn screen(mut self) -> Box<dyn Screen> {
        self.skills.sort_by_cached_key(|s| s.name.to_lowercase());
        Box::new(self)
    }
}

fn show_saved(
    pane: &mut SettingsPane,
    updated: Skills,
    adding: bool,
    cx: &mut Context<SettingsPane>,
) {
    pane.form = None;
    pane.clear_search = adding;
    pane.focus_pending = true;
    pane.scroll = gpui::ScrollHandle::new();
    pane.display(updated.screen(), cx);
    pane.changed(cx);
}

fn add(call: Call) -> Action {
    Action::with_client(move |pane, client, cx| {
        let call = call.clone();
        pane.run(
            cx,
            async move {
                client.verify_connection().await?;
                let result = call.send::<Skills>(&client).await;
                Ok(result.map_err(|error| save_error(&call, &error)))
            },
            move |pane, result, cx| match result {
                Ok(updated) => show_saved(pane, updated, true, cx),
                Err(message) => pane.error = Some(message),
            },
        );
    })
}

fn status(error: &anyhow::Error) -> Option<u16> {
    error
        .downcast_ref::<desktop_core::ServerError>()
        .map(|e| e.status.as_u16())
}

fn edit_error(error: &anyhow::Error) -> String {
    match status(error) {
        Some(404) => {
            "This skill is no longer available. Copy your edits before leaving this screen.".into()
        }
        Some(400) => {
            "Check the YAML front matter in SKILL.md. Include both a name and a description.".into()
        }
        _ => action::failure(error, "save the skill"),
    }
}

fn save_error(call: &Call, error: &anyhow::Error) -> String {
    match (call, status(error)) {
        (Call::Post(path, _), Some(400)) if path == "/v1/skills" =>
            "Check the skill name and the YAML front matter in any pasted SKILL.md.".into(),
        (Call::Post(path, _), Some(409)) if path == "/v1/skills" =>
            "That skill name is already in use. Choose another name, including in any pasted SKILL.md.".into(),
        (Call::Post(_, _), Some(404 | 409)) =>
            "No selected skills could be imported. Go back and find skills again.".into(),
        _ => action::failure(error, "save the skill"),
    }
}

impl Screen for Skills {
    fn body(&self, ui: &Ui) -> Div {
        let link = sync::controls(ui);
        let add = ui.menu(
            "add-skill",
            "Add Skill",
            vec![
                (
                    "Add from URL…".into(),
                    false,
                    Action::edit(|| discover(String::new())),
                ),
                ("Add Manually…".into(), false, Action::edit(create)),
            ],
        );
        let mut rows: Vec<_> = self
            .skills
            .iter()
            .filter(|s| {
                ui.matches(&s.name) || ui.matches(&s.description) || ui.matches(&s.directory_name)
            })
            .map(|s| s.row(ui))
            .collect();
        if rows.is_empty() {
            rows.push(ui.empty(if self.skills.is_empty() {
                "No skills yet."
            } else {
                "No matching skills"
            }));
        }
        ui.stack()
            .child(
                row()
                    .gap(px(10.))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .when(self.skills.len() > 6 || !ui.query.is_empty(), |col| {
                                col.child(ui.search())
                            }),
                    )
                    .children(link.buttons)
                    .child(add),
            )
            .child(ui.section("Skills", rows))
            .child(ui.note(link.note))
    }
}

impl Skill {
    fn path(&self) -> String {
        format!("/v1/skills/{}", segment(&self.directory_name))
    }
    fn row(&self, ui: &Ui) -> Div {
        let edit = editor::open(self);
        let remove = editor::remove(self);
        let detail = if self.invalid {
            "Invalid SKILL.md".into()
        } else {
            self.description.clone()
        };
        row()
            .gap(px(10.))
            .child(icon(Glyph::Book, 18.).text_color(ui.cx.theme().muted_foreground))
            .child(
                column()
                    .flex_1()
                    .min_w_0()
                    .child(div().truncate().child(self.name.clone()))
                    .when(!detail.is_empty(), |col| {
                        col.child(ui.note(detail).truncate())
                    }),
            )
            .child(
                ui.button(format!("edit-{}", self.directory_name), "Edit…", edit)
                    .accessibility_label(format!("Edit skill {}", self.name)),
            )
            .child(
                ui.button(format!("remove-{}", self.directory_name), "Remove…", remove)
                    .ghost()
                    .accessibility_label(format!("Remove skill {}", self.name))
                    .text_color(ui.cx.theme().danger),
            )
    }
}

fn update_request(path: &str, draft: &str) -> Call {
    Call::Put(path.into(), json!({"content":draft}))
}

fn create_request(values: &Values) -> Call {
    let mut body = json!({"name":values.text("name"),"description":values.text("description")});
    if let Some(content) = values.optional("content") {
        body["content"] = json!(content);
    }
    Call::Post("/v1/skills".into(), body)
}

fn create() -> Form {
    Form::new("Add Skill", "Create", |v| Ok(add(create_request(v))))
        .primary(|v| v.optional("name").map(|_| "Create".into()))
        .field(
            Field::new("name", "Name")
                .hint("Deploy checklist")
                .required(),
        )
        .field(
            Field::new("description", "Description").hint("When should the agent use this skill?"),
        )
        .field(
            Field::new("content", "Skill content")
                .area(174.)
                .hint("Write instructions or paste SKILL.md")
                .help("A pasted SKILL.md with front matter supplies its own name and description."),
        )
}

fn discover(initial: String) -> Form {
    Form::new("Import Skills", "Find Skills", |v| {
        let source = skill_source(v.text("source"))?.to_owned();
        Ok(Call::Post(
            "/v1/skills/discover-remote".into(),
            json!({"source":source}),
        )
        .then(move |pane, found: Skills, cx| {
            match candidates(source.clone(), found.skills) {
                Some(form) => pane.edit(form, cx),
                None => pane.error = Some("No skills found at this source.".into()),
            }
        }))
    })
    .field(
        Field::new("source", "Source")
            .initial(initial)
            .help("Enter a Git URL or a GitHub or GitLab repository. Leave credentials out of the URL.")
            .hint("owner/repository")
            .required(),
    )
    .primary(|v| v.optional("source").map(|_| "Find Skills".into()))
}

fn skill_source(source: &str) -> Result<&str> {
    let address = source.trim();
    ensure!(
        !address.is_empty() && !address.chars().any(char::is_control),
        "Enter a skill source."
    );
    let url = address
        .strip_prefix("github:")
        .or_else(|| address.strip_prefix("gitlab:"))
        .unwrap_or(address);
    if let Ok(url) = url::Url::parse(url)
        && matches!(url.scheme(), "https" | "http" | "ssh")
    {
        let has_secret = url.query_pairs().any(|(key, _)| {
            matches!(
                key.to_ascii_lowercase().as_str(),
                "token" | "access_token" | "private_token" | "api_key" | "password"
            )
        });
        ensure!(
            (url.scheme() == "ssh" || url.username().is_empty())
                && url.password().is_none()
                && !has_secret,
            "Remove credentials from the skill source before continuing."
        );
    }
    Ok(address)
}

fn candidates(source: String, mut found: Vec<Skill>) -> Option<Form> {
    if found.is_empty() {
        return None;
    }
    let mut directories = std::collections::HashSet::new();
    found.retain(|s| directories.insert(s.directory_name.clone()));
    let selectable: Vec<String> = found
        .iter()
        .filter(|s| !s.already_exists)
        .map(|s| s.directory_name.clone())
        .collect();
    let selectable = Rc::new(selectable);
    let names = selectable.clone();
    let previous = source.clone();
    let preview = source.split(['?', '#']).next().unwrap_or_default();
    let note = format!(
        "Source  {preview}\n\nImport only from a source you trust. Skills can instruct your agents to run commands."
    );
    let mut form = Form::new(
        format!("Skills Found ({})", found.len()),
        "Import",
        move |v| Ok(add(import(&source, &names, v)?)),
    )
    .back(Action::edit(move || discover(previous.clone())))
    .note(note);
    for skill in found {
        let field = Field::new(skill.directory_name, skill.name).help(skill.description);
        form = form.field(if skill.already_exists {
            field.info("Already added")
        } else {
            field.checkbox(true)
        });
    }
    Some(form.primary(
        move |v| match selectable.iter().filter(|name| v.checked(name)).count() {
            0 => None,
            1 => Some("Import 1 Skill".into()),
            count => Some(format!("Import {count} Skills")),
        },
    ))
}

fn import(source: &str, names: &[String], v: &Values) -> Result<Call> {
    let selected: Vec<_> = names.iter().filter(|name| v.checked(name)).collect();
    ensure!(!selected.is_empty(), "Choose at least one skill.");
    Ok(Call::Post(
        "/v1/skills/import-remote".into(),
        json!({"source":source,"skillNames":selected}),
    ))
}

#[cfg(test)]
mod tests;
