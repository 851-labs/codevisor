use super::*;
use config::ConfigField;

#[derive(Deserialize)]
struct Catalog {
    entries: Vec<Entry>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Entry {
    id: String,
    name: String,
    description: String,
    publisher: String,
    version: String,
    docs_url: Option<String>,
    age_rating: Option<u8>,
    install: Install,
    pub accounts: Option<accounts::Spec>,
}

#[derive(Clone, Deserialize)]
struct Install {
    kind: String,
    command: Option<String>,
    url: Option<String>,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    fields: Vec<ConfigField>,
}

pub(super) fn path(id: &str) -> String {
    format!("/v1/plugins/catalog/{}", segment(id))
}

struct Browse {
    catalog: Catalog,
    installed: Vec<Server>,
}

pub(crate) async fn catalog(client: &Client) -> Result<Box<dyn Screen>> {
    let (catalog, installed) =
        tokio::try_join!(client.get("/v1/plugins/catalog"), client.get("/v1/mcps"))?;
    Ok(Box::new(Browse { catalog, installed }))
}

impl Screen for Browse {
    fn body(&self, ui: &Ui) -> Div {
        let mut rows = vec![];
        for entry in &self.catalog.entries {
            if ![&entry.name, &entry.publisher, &entry.description]
                .iter()
                .any(|v| ui.matches(v))
            {
                continue;
            }
            let mut row = ui.line(entry.name.clone(), entry.description.clone());
            if let Some(server) = self
                .installed
                .iter()
                .find(|s| s.catalog_id.as_ref() == Some(&entry.id))
            {
                row = row.child(ui.button(
                    entry.id.clone(),
                    "Open",
                    Action::go(Page::Plugin(server.id.clone())),
                ));
            } else {
                row = row.child(ui.button(entry.id.clone(), "Add…", entry.setup()));
            }
            rows.push(row);
        }
        if rows.is_empty() {
            rows.push(ui.empty("No matching plugins"));
        }
        ui.stack()
            .child(ui.search())
            .child(ui.section("Plugin Catalog", rows))
    }
}

#[derive(Deserialize)]
struct SignIn {
    oauth: String,
}

impl Entry {
    fn setup(&self) -> Action {
        let entry = self.clone();
        if self.install.kind == "remote" {
            Call::Get(format!("{}/sign-in", path(&self.id)))
                .then(move |pane, sign_in: SignIn, cx| pane.edit(entry.form(&sign_in.oauth), cx))
        } else {
            Action::edit(move || entry.form("none"))
        }
    }

    fn form(&self, sign_in: &str) -> Form {
        let rating = self
            .age_rating
            .map(|r| format!(" · {r}+"))
            .unwrap_or_default();
        let mut note = format!(
            "{} · {}{rating}\n{}",
            self.publisher, self.version, self.description
        );
        if let Some(command) = &self.install.command {
            note.push_str(&format!("\n\nThis plugin runs a command on your machine. Only install software you trust.\n{command} {}",self.install.args.join(" ")));
        }
        if let Some(url) = &self.install.url {
            note.push_str(&format!("\n\n{url}"));
        }
        let path = format!("{}/install", path(&self.id));
        let config = self.install.fields.clone();
        let required = sign_in == "required";
        let optional = sign_in == "optional";
        let mut form = Form::new(format!("Add {}", self.name), "Install", move |values| {
            let mut body = json!({"values":config::submitted(&config,values)?});
            if required || optional {
                body["authType"] = json!(if required || values.checked("oauth") {
                    "oauth"
                } else {
                    "none"
                });
            }
            Ok(installed(Call::Post(path.clone(), body)))
        })
        .note(note);
        if optional {
            form = form.field(Field::new("oauth", "Use OAuth").toggle(true));
        }
        if let Some(url) = &self.docs_url {
            form = form.extra("Documentation", Action::link(url.clone()));
        }
        config::fields(form, &self.install.fields, &Value::Null, &[])
    }
}
