use super::*;
use anyhow::ensure;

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
    let mut list: Skills = client.get("/v1/skills").await?;
    list.skills.sort_by_cached_key(|s| s.name.to_lowercase());
    Ok(Box::new(list))
}

impl Screen for Skills {
    fn body(&self, ui: &Ui) -> Div {
        let add = ui
            .actions()
            .child(ui.button("import", "Add from URL…", Action::edit(discover)))
            .child(
                ui.button("create", "Add Manually…", Action::edit(create))
                    .primary(),
            );
        let mut rows: Vec<_> = self
            .skills
            .iter()
            .filter(|s| ui.matches(&s.name) || ui.matches(&s.description))
            .map(|s| s.row(ui))
            .collect();
        if rows.is_empty() {
            rows.push(ui.empty(if self.skills.is_empty() {
                "No Skills"
            } else {
                "No matching skills"
            }));
        }
        ui.stack()
            .child(add)
            .when(self.skills.len() > 6, |col| col.child(ui.search()))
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
            pane.edit(
                Form::new(title.clone(), "Save", move |v| {
                    Ok(Call::Put(target.clone(), json!({"content":v.raw("content")})).save())
                })
                .field(
                    Field::new("content", "SKILL.md")
                        .area(300.)
                        .initial(document.content),
                ),
                cx,
            );
        });
        let remove = Call::Delete(self.path()).save().confirm(
            format!("Remove “{}”?", self.name),
            "It will be removed from every device.",
            "Remove Skill",
        );
        let detail = if self.invalid {
            "Invalid SKILL.md".into()
        } else {
            self.description.clone()
        };
        ui.line(self.name.clone(), detail)
            .child(ui.button(format!("edit-{}", self.directory_name), "Edit", edit))
            .child(
                ui.button(format!("remove-{}", self.directory_name), "Remove…", remove)
                    .ghost()
                    .text_color(ui.cx.theme().danger),
            )
    }
}

fn create() -> Form {
    Form::new("Add Skill", "Create", |v| {
        let mut body = json!({"name":v.text("name"),"description":v.text("description")});
        if let Some(content) = v.optional("content") {
            body["content"] = json!(content);
        }
        Ok(Call::Post("/v1/skills".into(), body).save())
    })
    .field(Field::new("name", "Name").required())
    .field(Field::new("description", "Description").hint("When should the agent use this skill?"))
    .field(
        Field::new("content", "Instructions")
            .area(174.)
            .hint("Write instructions or paste SKILL.md"),
    )
}

fn discover() -> Form {
    Form::new("Add from URL", "Find Skills", |v| {
        let source = v.text("source").to_owned();
        Ok(Call::Post(
            "/v1/skills/discover-remote".into(),
            json!({"source":source}),
        )
        .then(move |pane, found: Skills, cx| {
            match candidates(source.clone(), found.skills) {
                Some(form) => pane.edit(form, cx),
                None => pane.error = Some("No new skills found at this source.".into()),
            }
        }))
    })
    .field(
        Field::new("source", "GitHub URL or repository")
            .hint("owner/repository")
            .required(),
    )
}

fn candidates(source: String, found: Vec<Skill>) -> Option<Form> {
    let available: Vec<_> = found.into_iter().filter(|s| !s.already_exists).collect();
    if available.is_empty() {
        return None;
    }
    let names: Vec<_> = available.iter().map(|s| s.directory_name.clone()).collect();
    let mut form = Form::new("Choose Skills", "Import", move |v| {
        let selected: Vec<_> = names
            .iter()
            .enumerate()
            .filter(|(i, _)| v.checked(&i.to_string()))
            .map(|(_, name)| name)
            .collect();
        ensure!(!selected.is_empty(), "Choose at least one skill.");
        Ok(Call::Post(
            "/v1/skills/import-remote".into(),
            json!({"source":source,"skillNames":selected}),
        )
        .save())
    })
    .note("Import only from a source you trust. Skills can instruct your agents to run commands.");
    for (i, skill) in available.into_iter().enumerate() {
        form = form.field(
            Field::new(i.to_string(), skill.name)
                .help(skill.description)
                .toggle(true),
        );
    }
    Some(form)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn uses_the_directory_identity_for_read_update_and_removal() {
        let skill: Skill =
            serde_json::from_value(json!({"name":"Title","directoryName":"a b/#?"})).unwrap();
        assert_eq!(skill.path(), "/v1/skills/a%20b%2F%23%3F");
    }
    #[test]
    fn already_installed_skills_cannot_be_reimported() {
        let skill: Skill = serde_json::from_value(
            json!({"name":"Title","directoryName":"title","alreadyExists":true}),
        )
        .unwrap();
        assert!(candidates("owner/repo".into(), vec![skill]).is_none());
    }
}
