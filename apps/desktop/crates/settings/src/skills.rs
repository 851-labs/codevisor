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

fn save(call: Call) -> Action {
    let adding = matches!(call, Call::Post(..));
    Action::with_client(move |pane, client, cx| {
        let call = call.clone();
        pane.run(
            cx,
            async move {
                let result = call.send::<Skills>(&client).await;
                Ok(result.map_err(|error| save_error(&call, &error)))
            },
            move |pane, result, cx| match result {
                Ok(updated) => {
                    pane.form = None;
                    pane.clear_search = adding;
                    pane.focus_pending = true;
                    pane.scroll = gpui::ScrollHandle::new();
                    pane.display(updated.screen(), cx);
                    pane.changed(cx);
                }
                Err(message) => pane.error = Some(message),
            },
        );
    })
}

fn save_error(call: &Call, error: &anyhow::Error) -> String {
    let status = error
        .downcast_ref::<desktop_core::ServerError>()
        .map(|e| e.status.as_u16());
    match (call, status) {
        (Call::Put(..), Some(400)) =>
            "Check the YAML front matter in SKILL.md. Include both a name and a description.".into(),
        (Call::Post(path, _), Some(400)) if path == "/v1/skills" =>
            "Check the skill name and the YAML front matter in any pasted SKILL.md.".into(),
        (Call::Post(path, _), Some(409)) if path == "/v1/skills" =>
            "That skill name is already in use. Choose another name, including in any pasted SKILL.md.".into(),
        (Call::Post(_, _), Some(404 | 409)) =>
            "No selected skills could be imported. Go back and find skills again.".into(),
        (Call::Delete(_), _) => action::failure(error, "remove the skill"),
        _ => action::failure(error, "save the skill"),
    }
}

impl Screen for Skills {
    fn body(&self, ui: &Ui) -> Div {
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
                    .child(add),
            )
            .child(ui.section("Skills", rows))
            .child(ui.note("Skills are shared across your machines."))
    }
}

impl Skill {
    fn path(&self) -> String {
        format!("/v1/skills/{}", segment(&self.directory_name))
    }
    fn row(&self, ui: &Ui) -> Div {
        let path = self.path();
        let title = self.name.clone();
        let edit = Call::Get(path.clone()).then(move |pane, document: Content, cx| {
            let target = path.clone();
            pane.edit(editor(title.clone(), target, document.content), cx);
        });
        let remove = save(Call::Delete(self.path())).confirm(
            format!("Remove “{}”?", self.name),
            format!("The folder “{}”, including SKILL.md and all supporting files, will be removed from every device.", self.directory_name),
            "Remove Skill",
        );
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

fn editor(title: String, path: String, original: String) -> Form {
    Form::new("Edit Skill", "Save", move |v| {
        Ok(save(update_request(&path, v)))
    })
    .note(title)
    .field(
        Field::new("content", "SKILL.md")
            .area(300.)
            .initial(original.clone())
            .help("Include name and description in the YAML front matter."),
    )
    .primary(move |values| {
        let content = values.raw("content");
        (!content.trim().is_empty() && content != original).then(|| "Save".into())
    })
}

fn update_request(path: &str, values: &Values) -> Call {
    Call::Put(path.into(), json!({"content":values.raw("content")}))
}

fn create_request(values: &Values) -> Call {
    let mut body = json!({"name":values.text("name"),"description":values.text("description")});
    if let Some(content) = values.optional("content") {
        body["content"] = json!(content);
    }
    Call::Post("/v1/skills".into(), body)
}

fn create() -> Form {
    Form::new("Add Skill", "Create", |v| Ok(save(create_request(v))))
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
        move |v| Ok(save(import(&source, &names, v)?)),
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
mod tests {
    use super::*;

    #[test]
    fn creation_uses_a_template_for_blank_content_and_preserves_pasted_front_matter() {
        let mut values = Values(
            [
                ("name".into(), " Deploy ".into()),
                ("description".into(), " Release guide ".into()),
                ("content".into(), "  \n".into()),
            ]
            .into(),
        );
        let Call::Post(route, body) = create_request(&values) else {
            panic!()
        };
        assert_eq!(route, "/v1/skills");
        assert_eq!(body, json!({"name":"Deploy","description":"Release guide"}));
        let pasted = "---\nname: other\ndescription: Checklist\n---\n\n  Step";
        values.0.insert("content".into(), format!("\n{pasted}\n"));
        let Call::Post(_, body) = create_request(&values) else {
            panic!()
        };
        assert_eq!(body["content"], pasted);
    }

    #[test]
    fn edits_keep_raw_markdown_and_explain_validation_errors_without_quoting_the_file() {
        let document = "  ---\nname: deploy\n---\n\n  Step\n";
        let values = Values([("content".into(), document.into())].into());
        let call = update_request("/v1/skills/deploy", &values);
        let Call::Put(route, body) = &call else {
            panic!()
        };
        assert_eq!(route, "/v1/skills/deploy");
        assert_eq!(body, &json!({"content":document}));
        let error = desktop_core::ServerError {
            status: reqwest::StatusCode::BAD_REQUEST,
            message: document.into(),
        }
        .into();
        let message = save_error(&call, &error);
        assert!(message.contains("description"));
        assert!(!message.contains("deploy"));
    }
    #[test]
    fn accepts_supported_repositories_and_refs_but_rejects_embedded_credentials() {
        for source in [
            "github:org/repo/path#tag",
            "gitlab:org/repo",
            "git@example.test:org/repo.git",
            "ssh://git@example.test/repo",
            "https://example.test/org/repo.git#dev",
        ] {
            assert_eq!(skill_source(&format!("  {source}  ")).unwrap(), source);
        }
        for source in [
            "github:https://user@example.test/repo.git",
            "ssh://git:key@example.test/repo",
            "https://example.test/repo?access_token=fake",
            "owner/repo\nmore",
        ] {
            assert!(skill_source(source).is_err());
        }
    }
    #[test]
    fn uses_the_directory_identity_for_read_update_and_removal() {
        let skill: Skill =
            serde_json::from_value(json!({"name":"Title","directoryName":"a b/#?"})).unwrap();
        assert_eq!(skill.path(), "/v1/skills/a%20b%2F%23%3F");
    }
    #[test]
    fn discovery_keeps_installed_skills_visible_next_to_new_ones() {
        let found = serde_json::from_value(json!([
            {"name":"Existing","directoryName":"old","alreadyExists":true},
            {"name":"New","directoryName":"new","alreadyExists":false}
        ]))
        .unwrap();
        let form = candidates("owner/repo".into(), found).unwrap();
        assert_eq!(form.fields.len(), 2);
    }
    #[test]
    fn already_installed_skills_cannot_be_reimported() {
        let skill: Skill = serde_json::from_value(
            json!({"name":"Title","directoryName":"title","alreadyExists":true}),
        )
        .unwrap();
        let form = candidates("owner/repo".into(), vec![skill]).unwrap();
        assert!(
            form.action(&Values([("title".into(), "true".into())].into()))
                .is_err()
        );
    }

    #[test]
    fn import_sends_only_selected_directory_names_and_never_an_empty_selection() {
        let names = ["one".to_owned(), "two".to_owned()];
        let mut input = Values(
            [
                ("one".into(), "false".into()),
                ("installed".into(), "true".into()),
            ]
            .into(),
        );
        assert!(import("gitlab:owner/repo", &names, &input).is_err());
        input.0.insert("two".into(), "true".into());
        let Call::Post(route, body) = import("gitlab:owner/repo", &names, &input).unwrap() else {
            panic!()
        };
        assert_eq!(route, "/v1/skills/import-remote");
        assert_eq!(
            body,
            json!({"source":"gitlab:owner/repo","skillNames":["two"]})
        );
    }
}
