mod preview;

use super::*;
use config::ConfigField;
use desktop_ui::Activate;
use gpui_component::menu::ContextMenuExt;
use preview::OAuth;
pub(super) use preview::Preview;

#[derive(Deserialize)]
struct Catalog {
    entries: Vec<Entry>,
}

#[derive(Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Entry {
    id: String,
    name: String,
    description: String,
    publisher: String,
    source: Option<String>,
    version: String,
    url: Option<String>,
    docs_url: Option<String>,
    age_rating: Option<u8>,
    install: Install,
    #[serde(default)]
    capabilities: lists::Capabilities,
    pub accounts: Option<accounts::Spec>,
}

#[derive(Clone, Deserialize, PartialEq)]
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
    entries: Vec<Preview>,
    installed: Vec<Server>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Policy {
    age_ratings: Vec<AgeRating>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AgeRating {
    plugin_id: String,
    minimum_age: u8,
}

impl Policy {
    async fn load(cloud: Option<&CloudSession>) -> Self {
        let Some(cloud) = cloud else {
            return Self::default();
        };
        let Ok(response) = cloud.plugin_policy_request().send().await else {
            return Self::default();
        };
        if !response.status().is_success() {
            return Self::default();
        }
        response.json().await.unwrap_or_default()
    }

    fn rating(&self, entry: &Entry) -> Option<u8> {
        self.age_ratings
            .iter()
            .find(|rating| rating.plugin_id == entry.id)
            .map(|rating| rating.minimum_age)
            .filter(|age| matches!(*age, 4 | 9 | 13 | 16 | 18))
            .or(entry.age_rating)
    }
}

async fn preferences(cloud: Option<&CloudSession>) {
    let Some(cloud) = cloud else {
        return;
    };
    let _ = cloud.load_publishers().await;
}

pub(crate) async fn catalog(
    client: &Client,
    cloud: Option<&CloudSession>,
) -> Result<Box<dyn Screen>> {
    let (catalog, installed, (), policy) = tokio::join!(
        client.get::<Catalog>("/v1/plugins/catalog"),
        client.get("/v1/mcps"),
        preferences(cloud),
        Policy::load(cloud)
    );
    let entries = catalog?
        .entries
        .into_iter()
        .filter(|entry| entry.listed())
        .map(|entry| Preview::new(entry, &policy))
        .collect();
    Ok(Box::new(Browse {
        entries,
        installed: installed?,
    }))
}

impl Screen for Browse {
    fn body(&self, ui: &Ui) -> Div {
        let mut items = Vec::new();
        let blocked = ui
            .pane
            .cloud
            .as_ref()
            .map(|s| s.publishers.snapshot())
            .unwrap_or_default();
        for preview in self.entries.iter().filter(|p| p.entry.matches(&ui.query)) {
            let entry = &preview.entry;
            let owner = entry.owner();
            if entry.hidden_by(&blocked) {
                continue;
            }
            let block = owner.and_then(|owner| publishers::catalog(ui, preview, owner));
            let installed = self
                .installed
                .iter()
                .find(|s| s.catalog_id.as_ref() == Some(&entry.id));
            let (label, action) = match installed {
                Some(server) => ("Open", Action::go(Page::Plugin(server.id.clone()))),
                None => ("Add", preview.setup(block.clone())),
            };
            items.push(entry.tile(ui, label, action, block));
        }
        let body = ui.stack().child(
            row()
                .gap(px(8.))
                .child(div().flex_1().min_w_0().child(ui.search()))
                .when(ui.pane.cloud.is_some(), |r| r.child(publishers::manage(ui))),
        );
        if items.is_empty() {
            return body.child(ui.empty(if ui.query.is_empty() {
                "No plugins available"
            } else {
                "No matching plugins"
            }));
        }
        body.child(
            row()
                .w_full()
                .flex_none()
                .flex_wrap()
                .gap_x(px(24.))
                .children(items),
        )
    }
}

pub(super) fn changed(pane: &mut SettingsPane, cx: &mut Context<SettingsPane>) {
    pane.dismiss(cx);
    pane.reload(cx);
    pane.message =
        Some("The catalog entry changed. Review the latest version before installing.".into());
}

impl Entry {
    fn publisher_id(&self) -> &str {
        self.id.split('/').next().unwrap_or_default()
    }

    fn owner(&self) -> Option<publishers::Publisher> {
        publishers::Publisher::plugin(&self.id)
    }

    fn hidden_by(&self, blocked: &std::collections::BTreeSet<publishers::Publisher>) -> bool {
        !blocked.is_empty()
            && publishers::Publisher::parse(self.publisher_id())
                .is_some_and(|p| blocked.contains(&p))
    }

    fn listed(&self) -> bool {
        matches!(
            self.source.as_deref(),
            None | Some("first-party" | "popular")
        )
    }

    fn matches(&self, query: &str) -> bool {
        let text = format!(
            "{} {} {} {}",
            self.name, self.description, self.publisher, self.id
        )
        .to_lowercase();
        query.split_whitespace().all(|word| text.contains(word))
    }

    fn tile(
        &self,
        ui: &Ui,
        label: &'static str,
        action: Action,
        block: Option<Action>,
    ) -> gpui::AnyElement {
        let theme = ui.cx.theme();
        let name = self.name.clone();
        let mark = artwork::Artwork::new(ui, &self.id, &name, self.url.as_deref(), 36.);
        let target = action.clone();
        let tile = row()
            .w(px(240.))
            .flex_grow(1.)
            .min_w_0()
            .py(px(6.))
            .gap(px(12.))
            .child(
                row()
                    .id(format!("tile-{}", self.id))
                    .role(gpui::Role::Button)
                    .aria_label(name.clone())
                    .aria_description(self.description.clone())
                    .focusable()
                    .tab_index(0)
                    .focus_visible(|style| style.bg(theme.list_hover))
                    .flex_1()
                    .min_w_0()
                    .gap(px(12.))
                    .rounded(px(8.))
                    .cursor_pointer()
                    .hover(|r| r.bg(theme.list_hover))
                    .child(mark)
                    .child(div().flex_1().truncate().child(name.clone()))
                    .on_activate(
                        ui.cx
                            .listener(move |pane, _, _, cx| target.invoke(pane, cx)),
                    ),
            )
            .child(
                ui.button(self.id.clone(), label, action)
                    .accessibility_label(format!("{label} {name}"))
                    .rounded_full()
                    .min_w(px(56.)),
            );
        let website = self
            .docs_url
            .as_ref()
            .filter(|url| action::safe_link(url))
            .map(|url| ui.context_item("Website", Action::link(url.clone())));
        let block = block.map(|action| ui.context_item("Block Publisher…", action));
        if website.is_none() && block.is_none() {
            return tile.into_any_element();
        }
        tile.id(format!("catalog-{}", self.id))
            .context_menu(move |menu, _, _| {
                menu.when_some(website.as_ref(), |menu, item| menu.item(item()))
                    .when_some(block.as_ref(), |menu, item| menu.item(item()))
            })
            .into_any_element()
    }

    fn details(&self, form: Form, block: Option<Action>) -> Form {
        let mut form = self.capabilities.preview_fields(form);
        if let Some(url) = self.docs_url.as_ref().filter(|url| action::safe_link(url)) {
            form = form.extra("Documentation", Action::link(url.clone()));
        }
        form = form.extra("Plugin Terms", Action::link(TERMS));
        if let Some(block) = block {
            form = form.extra("Block Publisher…", block);
        }
        form
    }

    fn install_request(&self, mode: OAuth, values: &Values) -> Result<(Call, Setup)> {
        let path = format!("{}/install", path(&self.id));
        let mut body = json!({"values":config::submitted(&self.install.fields,values)?});
        let setup = if let Some(spec) = &self.accounts {
            Setup::Account(spec.clone())
        } else if mode == OAuth::Optional && !values.checked("oauth") {
            body["authType"] = json!("none");
            Setup::SkipSignIn
        } else {
            if mode != OAuth::None {
                body["authType"] = json!("oauth");
            }
            Setup::Automatic
        };
        Ok((Call::Post(path, body), setup))
    }
}

#[cfg(test)]
mod tests;
