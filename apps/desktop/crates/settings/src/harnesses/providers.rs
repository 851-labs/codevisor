mod flow;
mod methods;
mod shared;

use super::*;
use accounts::profiles::Profiles;
use anyhow::{Context as AnyhowContext, ensure};
use credentials::Document;
use flow::Login;
use gpui_kit_assets::IconName;
use shared::Shared;
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Provider {
    id: String,
    name: String,
    methods: Vec<Method>,
    credential_type: Option<String>,
    account_label: Option<String>,
    #[serde(skip)]
    stored: bool,
}

#[derive(Clone)]
struct Selection {
    id: String,
    oauth: bool,
    stored: bool,
}

impl From<&Provider> for Selection {
    fn from(provider: &Provider) -> Self {
        Self {
            id: provider.id.clone(),
            oauth: provider.oauth(),
            stored: provider.stored,
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(untagged)]
enum Method {
    Pi(String),
    OpenCode {
        id: String,
        label: String,
        #[serde(rename = "type")]
        kind: String,
        prompts: Vec<Prompt>,
    },
}

#[derive(Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Prompt {
    #[serde(default, alias = "id")]
    key: String,
    #[serde(rename = "type")]
    kind: String,
    message: String,
    placeholder: Option<String>,
    options: Vec<Choice>,
    required: Option<bool>,
    default_value: Option<String>,
    when: Option<Condition>,
}
#[derive(Clone, Deserialize, PartialEq)]
struct Choice {
    label: String,
    #[serde(alias = "id")]
    value: String,
    #[serde(alias = "description")]
    hint: Option<String>,
}
#[derive(Clone, Deserialize, PartialEq)]
struct Condition {
    key: String,
    op: String,
    value: String,
}

#[derive(Clone)]
enum Backend {
    Pi,
    OpenCode(String),
}

impl Backend {
    fn root(&self) -> &'static str {
        match self {
            Self::Pi => "/v1/harnesses/pi",
            Self::OpenCode(_) => "/v1/harnesses/opencode",
        }
    }

    fn providers(&self) -> String {
        let root = self.root();
        match self {
            Self::Pi => format!("{root}/providers"),
            Self::OpenCode(id) => format!("{root}/accounts/{}/providers", segment(id)),
        }
    }
}

pub(super) struct Providers {
    profiles: Option<Profiles>,
    catalog: Result<Option<Catalog>, String>,
}

struct Catalog {
    backend: Backend,
    shared: Option<Shared>,
    providers: Vec<Provider>,
    inherited: Result<Vec<String>, String>,
}

impl Providers {
    pub async fn load(page: &AccountPage, id: &str) -> Result<Self> {
        let document = if page.shared() {
            Some(Document::load(&page.host).await?)
        } else {
            None
        };
        let profiles = match id {
            "pi" => None,
            "opencode" => Some(match &page.scope {
                Scope::Shared => {
                    Profiles::shared(document.as_ref().context("Missing shared credentials")?)?
                }
                Scope::Machine { profile } => {
                    Profiles::machine(&accounts::list(&page.host, id).await?, profile.as_deref())
                }
            }),
            _ => anyhow::bail!("Unsupported provider"),
        };
        let catalog = Catalog::load(&page.host, profiles.as_ref(), document.as_ref())
            .await
            .map_err(|error| action::failure(&error, "load providers"));
        Ok(Self { profiles, catalog })
    }

    pub fn body(&self, ui: &Ui, page: &AccountPage) -> Div {
        let mut view = ui.stack();
        if let Some(profiles) = &self.profiles {
            view = view.child(profiles.section(ui, page));
        }
        match &self.catalog {
            Ok(Some(catalog)) => view.child(catalog.body(ui, &page.host)),
            Ok(None) => {
                view.child(ui.empty("Choose or create an OpenCode profile to manage providers."))
            }
            Err(message) => view.child(ui.section(
                "",
                vec![ui.line("Couldn’t Load Providers", message.clone()).child(ui.button(
                    "retry-providers",
                    "Retry",
                    Action::new(SettingsPane::refresh),
                ))],
            )),
        }
    }
}

impl Catalog {
    async fn load(
        host: &Host,
        profiles: Option<&Profiles>,
        document: Option<&Document>,
    ) -> Result<Option<Self>> {
        let backend = match profiles {
            None => Backend::Pi,
            Some(profiles) => {
                let Some(id) = profiles.id() else {
                    return Ok(None);
                };
                if document.is_some() && id == "default" {
                    let accounts = accounts::list(host, "opencode").await?;
                    let mut defaults = accounts
                        .into_iter()
                        .filter(accounts::Account::default_profile);
                    let profile = defaults.next().context("Missing default profile")?;
                    ensure!(defaults.next().is_none(), "Ambiguous default profile");
                    Backend::OpenCode(profile.id)
                } else {
                    Backend::OpenCode(id.into())
                }
            }
        };
        let shared = document.map(|doc| Shared::new(doc, profiles.and_then(Profiles::id)));
        let call = shared
            .as_ref()
            .map_or_else(|| Call::Get(backend.providers()), Shared::list);
        let mut providers: Vec<Provider> = host.send(call).await?;
        Self::validate(&backend, &providers)?;
        let inherited = if let (Some(shared), Some(document)) = (&shared, document) {
            shared.merge(document, &mut providers)?;
            Ok(Vec::new())
        } else if profiles.is_none_or(Profiles::default_selected) {
            let profile = profiles.map(|_| "default");
            Self::machine_default(&mut providers, profile, Document::load(host).await)
                .map_err(|error| action::failure(&error, "load shared credentials"))
        } else {
            Ok(Vec::new())
        };
        providers.sort_by_cached_key(|p| p.name.to_lowercase());
        Ok(Some(Self {
            backend,
            shared,
            providers,
            inherited,
        }))
    }

    fn machine_default(
        providers: &mut [Provider],
        profile: Option<&str>,
        document: Result<Document>,
    ) -> Result<Vec<String>> {
        for provider in providers.iter_mut() {
            provider.methods.retain(Method::oauth);
            if !provider.oauth() {
                provider.stored = provider.credential_type.take().is_some();
                provider.account_label = None;
            }
        }
        let document = document?;
        Shared::new(&document, profile).inherited(&document, providers)
    }

    fn validate(backend: &Backend, providers: &[Provider]) -> Result<()> {
        let mut ids = HashSet::new();
        for provider in providers {
            ensure!(
                valid_id(&provider.id) && ids.insert(&provider.id),
                "Invalid provider"
            );
            let valid = match backend {
                Backend::Pi => matches!(
                    provider.credential_type.as_deref(),
                    None | Some("oauth" | "api_key")
                ),
                Backend::OpenCode(_) => matches!(
                    provider.credential_type.as_deref(),
                    None | Some("oauth" | "api" | "wellknown")
                ),
            };
            let mut methods = HashSet::new();
            ensure!(
                valid
                    && provider
                        .methods
                        .iter()
                        .all(|m| m.valid(backend) && methods.insert(m.id())),
                "Invalid provider methods"
            );
        }
        Ok(())
    }

    fn body(&self, ui: &Ui, host: &Host) -> Div {
        if matches!(&ui.pane.history.current, Page::HarnessAccounts(page) if page.adding_provider) {
            return self.chooser(ui, host);
        }
        let mut rows = match &self.inherited {
            Ok(names) => names
                .iter()
                .map(|name| {
                    row()
                        .gap(px(10.))
                        .child(
                            icon(IconName::KeyRound, 16.)
                                .text_color(ui.cx.theme().muted_foreground),
                        )
                        .child(ui.line(name.clone(), "").flex_1().min_w_0())
                        .child(ui.note("Shared"))
                })
                .collect::<Vec<_>>(),
            Err(message) => vec![ui.note(message.clone())],
        };
        rows.extend(
            self.providers
                .iter()
                .filter(|p| p.credential_type.is_some())
                .map(|p| p.row(ui, host, self)),
        );
        let can_add = self.providers.iter().any(Provider::available);
        let label = if rows.is_empty() {
            "Sign In…"
        } else {
            "Add Provider…"
        };
        let add = ui
            .button(
                "add-provider",
                label,
                Action::new(|pane, _| picker(pane, true)),
            )
            .disabled(!can_add || ui.busy());
        if rows.is_empty() {
            let hint = if can_add {
                "Sign in to a provider to start using this harness."
            } else {
                "No providers available."
            };
            return ui.section(
                "Providers",
                vec![ui.line("Not signed in", hint).child(add.primary())],
            );
        }
        ui.stack()
            .child(ui.section("Providers", rows))
            .child(ui.actions().child(add))
    }

    fn chooser(&self, ui: &Ui, host: &Host) -> Div {
        let close = ui.button(
            "close-provider-picker",
            "Done",
            Action::new(|pane, _| picker(pane, false)),
        );
        let view = ui.stack().child(
            row()
                .gap(px(8.))
                .child(ui.search().flex_1().min_w_0())
                .child(close),
        );
        let rows = self
            .providers
            .iter()
            .filter(|p| p.available() && (ui.matches(&p.name) || ui.matches(&p.id)))
            .map(|p| p.choice(ui, host, self))
            .collect::<Vec<_>>();
        if rows.is_empty() {
            return view.child(ui.empty("No matching providers"));
        }
        view.child(ui.section("Add Provider", rows))
    }
}

fn picker(pane: &mut SettingsPane, visible: bool) {
    if let Page::HarnessAccounts(page) = &mut pane.history.current {
        page.adding_provider = visible;
        pane.clear_search = true;
        pane.focus_pending = true;
        pane.error = None;
        pane.message = None;
        pane.scroll = gpui::ScrollHandle::new();
    }
}

impl Provider {
    fn available(&self) -> bool {
        self.credential_type.as_deref() != Some("wellknown") && !self.methods.is_empty()
    }

    fn credential(&self) -> &str {
        match self.credential_type.as_deref() {
            Some("oauth") => self.account_label.as_deref().unwrap_or("Provider Account"),
            Some("api_key" | "api") => "API Key",
            Some("wellknown") => "External Credential",
            _ => "",
        }
    }

    fn oauth(&self) -> bool {
        self.credential_type.as_deref() == Some("oauth")
    }

    fn row(&self, ui: &Ui, host: &Host, catalog: &Catalog) -> Div {
        let login = Login::new(host, catalog, self);
        let symbol = if self.oauth() {
            IconName::CircleUser
        } else {
            IconName::KeyRound
        };
        row()
            .gap(px(10.))
            .child(icon(symbol, 16.).text_color(ui.cx.theme().muted_foreground))
            .child(
                ui.line(self.name.clone(), self.credential().to_owned())
                    .flex_1()
                    .min_w_0(),
            )
            .child(self.manage(ui, &login))
    }

    fn choice(&self, ui: &Ui, host: &Host, catalog: &Catalog) -> Div {
        let login = Login::new(host, catalog, self);
        let detail = if self.credential_type.is_some() {
            "Signed In".into()
        } else if self.stored {
            "Key configured".into()
        } else {
            self.methods
                .iter()
                .filter_map(Method::label)
                .collect::<Vec<_>>()
                .join(" · ")
        };
        ui.line(self.name.clone(), detail)
            .child(self.sign_in(ui, &login))
    }

    fn start(&self, login: &Login, method: &Method, label: &str) -> Action {
        let start = method.start(login.clone());
        if self.credential_type.is_none() && !self.stored {
            return start;
        }
        start.confirm(
            format!("Replace the credential for {}?", self.name),
            format!(
                "Signing in with {label} can replace the current credential. {}",
                login.impact()
            ),
            "Continue",
        )
    }

    fn sign_in(&self, ui: &Ui, login: &Login) -> gpui::AnyElement {
        let items = self
            .methods
            .iter()
            .filter_map(|method| {
                let label = method.label()?;
                let start = self.start(login, method, &label);
                let action = Action::new(move |pane, cx| {
                    picker(pane, false);
                    start.invoke(pane, cx);
                });
                Some((label, false, action))
            })
            .collect::<Vec<_>>();
        let id = format!("login-{}", self.id);
        let verb = if self.credential_type.is_some() {
            "Replace"
        } else {
            "Sign In"
        };
        let name = format!("{verb} · {}", self.name);
        if let [(method, _, start)] = items.as_slice() {
            return ui
                .button(id, format!("{verb}…"), start.clone())
                .accessibility_label(format!("{name} with {method}"))
                .into_any_element();
        }
        ui.named_menu(id, verb, name, items)
    }

    fn manage(&self, ui: &Ui, login: &Login) -> gpui::AnyElement {
        let mut items = Vec::new();
        if self.available() {
            for method in &self.methods {
                let Some(label) = method.label() else {
                    continue;
                };
                let start = self.start(login, method, &label);
                items.push((format!("Replace with {label}…"), false, start));
            }
        }
        let logout = login.remove().confirm(
            format!("Remove the credential for {}?", self.name),
            format!(
                "Agents using this credential will lose access to the provider. {}",
                login.impact()
            ),
            "Remove",
        );
        items.push(("Remove Credential…".into(), false, logout));
        ui.named_menu(
            format!("provider-{}", self.id),
            "More",
            format!("Actions for {}", self.name),
            items,
        )
    }
}

#[cfg(test)]
mod tests;
