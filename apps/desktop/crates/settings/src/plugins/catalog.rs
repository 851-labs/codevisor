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
struct Preferences {
    blocked_publishers: Vec<String>,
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

async fn preferences(cloud: Option<&CloudSession>) -> Preferences {
    let Some(cloud) = cloud else {
        return Preferences::default();
    };
    cloud.get("plugins/preferences").await.unwrap_or_default()
}

pub(crate) async fn catalog(
    client: &Client,
    cloud: Option<&CloudSession>,
) -> Result<Box<dyn Screen>> {
    let (catalog, installed, preferences, policy) = tokio::join!(
        client.get::<Catalog>("/v1/plugins/catalog"),
        client.get("/v1/mcps"),
        preferences(cloud),
        Policy::load(cloud)
    );
    let entries = catalog?
        .entries
        .into_iter()
        .filter(|entry| entry.listed(&preferences))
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
        for preview in self.entries.iter().filter(|p| p.entry.matches(&ui.query)) {
            let entry = &preview.entry;
            let installed = self
                .installed
                .iter()
                .find(|s| s.catalog_id.as_ref() == Some(&entry.id));
            let (label, action) = match installed {
                Some(server) => ("Open", Action::go(Page::Plugin(server.id.clone()))),
                None => ("Add", preview.setup()),
            };
            items.push(entry.tile(ui, label, action));
        }
        let body = ui.stack().child(ui.search());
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

    fn listed(&self, preferences: &Preferences) -> bool {
        let publisher = self.publisher_id();
        matches!(
            self.source.as_deref(),
            None | Some("first-party" | "popular")
        ) && !preferences
            .blocked_publishers
            .iter()
            .any(|p| p.eq_ignore_ascii_case(publisher))
    }

    fn matches(&self, query: &str) -> bool {
        let text = format!(
            "{} {} {} {}",
            self.name, self.description, self.publisher, self.id
        )
        .to_lowercase();
        query.split_whitespace().all(|word| text.contains(word))
    }

    fn tile(&self, ui: &Ui, label: &'static str, action: Action) -> gpui::AnyElement {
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
        let Some(url) = self.docs_url.as_ref().filter(|url| action::safe_link(url)) else {
            return tile.into_any_element();
        };
        let website = ui.context_item("Website", Action::link(url.clone()));
        tile.id(format!("catalog-{}", self.id))
            .context_menu(move |menu, _, _| menu.item(website()))
            .into_any_element()
    }

    fn details(&self, form: Form) -> Form {
        let mut form = self.capabilities.preview_fields(form);
        if let Some(url) = self.docs_url.as_ref().filter(|url| action::safe_link(url)) {
            form = form.extra("Documentation", Action::link(url.clone()));
        }
        form.extra("Plugin Terms", Action::link(TERMS))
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
mod tests {
    use super::*;

    fn entry() -> Entry {
        serde_json::from_value(json!({
            "id":"sample.dev/plugin","publisher":"Example","name":"Plugin","version":"1",
            "description":"Find messages","install":{"kind":"remote","url":"https://example.test/secret?hidden=1"}
        })).unwrap()
    }

    #[test]
    fn catalog_receipt_matches_the_cloud_contract_without_setup_values_or_tool_details() {
        let entry: Entry = serde_json::from_value(json!({
            "id":"io.github.Acme/notes", "publisher":"Acme", "name":"Notes", "version":"1.2.0",
            "description":"Find notes", "ageRating":13,
            "install":{"kind":"remote", "url":"https://example.test/private",
                "fields":[{"key":"header:auth","type":"secret","label":"Key","default":"sensitive"}]},
            "capabilities":{
                "tools":[{"name":"lookup","description":"List private notes"},{"name":"edit","effects":"external-write"}],
                "events":[{"name":"create"}],
                "panes":[{"title":"Notes","resourceUri":"ui://notes"}],
                "ingress":[{"name":"updates"}]
            }
        })).unwrap();
        let policy: Policy = serde_json::from_value(json!({
            "supportedAgeRating":16, "blocks":[],
            "ageRatings":[
                {"pluginId":"io.github.Acme/other", "minimumAge":4},
                {"pluginId":"io.github.Acme/notes", "minimumAge":18}
            ]
        }))
        .unwrap();
        let preview = Preview::new(entry, &policy);
        assert!(preview.summary().contains("18+"));
        let body = serde_json::to_value(preview.receipt()).unwrap();
        assert_eq!(
            body,
            json!({
                "pluginId":"io.github.Acme/notes",
                "consentKey":"aab152b146de6abba36b8f8bca0053106d3379271d63a101d2a5cc53ca79e407",
                "noticeVersion":1,
                "metadata":{
                    "name":"Notes","version":"1.2.0","publisher":"io.github.acme",
                    "description":"Find notes","ageRating":18,
                    "capabilities":{"tools":2,"events":1,"skills":0,"panes":1,"ingress":1}
                }
            })
        );
    }

    #[test]
    fn policy_absence_and_unknown_ratings_keep_the_declared_age() {
        for ratings in [
            json!([]),
            json!([{"pluginId":"sample.dev/other","minimumAge":16}]),
            json!([{"pluginId":"sample.dev/plugin","minimumAge":17}]),
        ] {
            let policy: Policy = serde_json::from_value(json!({"ageRatings":ratings})).unwrap();
            let mut entry = entry();
            entry.age_rating = Some(9);
            let preview = Preview::new(entry, &policy);
            assert!(preview.summary().contains("9+"));
            let body = serde_json::to_value(preview.receipt()).unwrap();
            assert_eq!(body["metadata"]["ageRating"], 9);
        }
    }

    #[test]
    fn optional_authorization_requires_the_selected_mode_and_respects_skip() {
        let entry = entry();
        for (mode, on, expected, skip) in [
            (OAuth::None, false, None, false),
            (OAuth::Optional, false, Some("none"), true),
            (OAuth::Optional, true, Some("oauth"), false),
            (OAuth::Required, false, Some("oauth"), false),
        ] {
            let values = Values([("oauth".into(), on.to_string())].into());
            let (Call::Post(path, body), setup) = entry.install_request(mode, &values).unwrap()
            else {
                panic!()
            };
            assert_eq!(path, "/v1/plugins/catalog/sample.dev%2Fplugin/install");
            assert_eq!(body["authType"].as_str(), expected);
            assert_eq!(matches!(setup, Setup::SkipSignIn), skip);
        }
    }

    #[test]
    fn package_preview_shows_the_executable_without_local_paths_or_arguments() {
        let mut entry = entry();
        entry.install = serde_json::from_value(json!({
            "kind":"package",
            "command":"/private/bin/runner",
            "args":["sensitive"]
        }))
        .unwrap();
        let preview = Preview::new(entry, &Policy::default()).summary();
        assert!(preview.contains("“runner” with 1 argument on the connected machine"));
        assert!(!preview.contains("private") && !preview.contains("sensitive"));
        assert!(preview.contains("hasn’t listed its capabilities"));
    }

    #[test]
    fn catalog_matches_each_word_and_filters_blocked_publishers_by_id() {
        let entry = entry();
        assert!(entry.matches("messages sample.dev example"));
        assert!(!entry.matches("sample.dev missing"));
        assert!(!entry.listed(&Preferences {
            blocked_publishers: vec!["sample.dev".into()]
        }));
        let summary = Preview::new(entry, &Policy::default()).summary();
        assert!(!summary.contains("hidden"));
        assert!(!summary.contains("secret"));
    }
}
