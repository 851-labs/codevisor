mod bridge;
mod card;
mod display;
mod host;
mod relay;
mod resource;
mod settings;

use crate::location;
use desktop_core::{Client, ServerError, segment};
use serde::Deserialize;
use serde_json::json;
use url::Url;

pub use bridge::{Message, theme_script};
pub use display::{PluginDisplay, PluginDisplayMode};
pub use resource::PluginAppResource;
pub use settings::PluginSettings;

#[derive(Clone, Copy)]
pub enum HostModes {
    Fixed,
    Conversation,
    Workspace,
}

impl HostModes {
    fn names(self, current: PluginDisplayMode) -> &'static str {
        match self {
            Self::Fixed => current.name(),
            Self::Conversation => "inline,pip",
            Self::Workspace => "inline,fullscreen,pip",
        }
    }
}

#[derive(Clone)]
pub enum Plugin {
    Pane {
        server: String,
        kind: String,
        workspace: Option<Workspace>,
    },
    App {
        view: String,
        server: Option<String>,
        mode: PluginDisplayMode,
        host: HostModes,
    },
}

#[derive(Clone)]
pub struct Workspace {
    id: String,
    cwd: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Failure {
    Missing,
    Uninstalled,
    Unavailable,
    Failed,
    Address,
    Expired,
}

impl Failure {
    pub fn message(self) -> &'static str {
        match self {
            Self::Missing => "This pane's plugin information is missing.",
            Self::Uninstalled => "This plugin is no longer installed.",
            Self::Unavailable => "This app view is no longer available.",
            Self::Failed => "The app couldn’t load.",
            Self::Address => "The server returned an unusable pane address.",
            Self::Expired => "This app link has expired. Try again to reopen it.",
        }
    }
}

impl From<anyhow::Error> for Failure {
    fn from(error: anyhow::Error) -> Self {
        match error
            .downcast_ref::<ServerError>()
            .map(|e| e.status.as_u16())
        {
            Some(404) => Self::Unavailable,
            _ => Self::Failed,
        }
    }
}

#[derive(Clone)]
pub struct Launch {
    pub url: Url,
    plugin: Plugin,
    secret: String,
    mount: Option<std::sync::Arc<relay::Mount>>,
}

#[derive(Deserialize)]
struct Issued {
    url: String,
}

#[derive(Deserialize)]
struct Installed {
    id: String,
}

impl Plugin {
    pub fn from_pane(
        provider: String,
        kind: String,
        resource: Option<String>,
    ) -> Result<Self, Failure> {
        if provider == "plugin-app" && kind == "app" {
            let view = resource.filter(|id| valid_id(id)).ok_or(Failure::Missing)?;
            return Ok(Self::App {
                view,
                server: None,
                mode: PluginDisplayMode::Fullscreen,
                host: HostModes::Fixed,
            });
        }
        let server = provider
            .strip_prefix("plugin:")
            .filter(|id| valid_plugin_pane(id, &kind))
            .ok_or(Failure::Missing)?;
        Ok(Self::Pane {
            server: server.to_owned(),
            kind,
            workspace: None,
        })
    }

    pub fn from_tab(
        pane: &desktop_core::navigation::Pane,
        cwd: Option<String>,
    ) -> Result<Self, Failure> {
        if pane.provider_id == "plugin-app" {
            return PluginAppResource::from_tab(pane)
                .ok_or(Failure::Missing)?
                .plugin(PluginDisplayMode::Fullscreen);
        }
        let mut plugin = Self::from_pane(
            pane.provider_id.clone(),
            pane.pane_type.clone(),
            pane.resource_id.clone(),
        )?;
        if let Self::Pane { workspace, .. } = &mut plugin {
            *workspace = Some(Workspace {
                id: pane.workspace_id.clone(),
                cwd,
            });
        }
        Ok(plugin)
    }

    fn token_path(&self) -> String {
        match self {
            Self::Pane { server, kind, .. } => format!(
                "/v1/plugins/{}/panes/{}/token",
                segment(server),
                segment(kind)
            ),
            Self::App { view, .. } => format!("/v1/plugins/apps/{}/token", segment(view)),
        }
    }

    pub async fn launch(&self, client: &Client, dark: bool) -> Result<Launch, Failure> {
        let server = match self {
            Self::Pane { server, .. } => Some(server),
            Self::App { server, .. } => server.as_ref(),
        };
        if let Some(server) = server {
            let installed: Vec<Installed> = client.get("/v1/mcps").await?;
            if !installed.iter().any(|item| &item.id == server) {
                return Err(Failure::Uninstalled);
            }
        }
        let body = self.token_body(dark);
        let issued: Issued = client.post(&self.token_path(), &body).await?;
        let locale = sys_locale::get_locale();
        let mut launch = self
            .resolve(client.base_url(), &issued.url, dark, locale.as_deref())
            .ok_or(Failure::Address)?;
        if client.is_relayed() {
            relay::mount(client.clone(), &mut launch)
                .await
                .map_err(|_| Failure::Failed)?;
        }
        Ok(launch)
    }

    fn token_body(&self, dark: bool) -> serde_json::Value {
        let Self::Pane { workspace, .. } = self else {
            return json!({});
        };
        let mut body = json!({"themeMode": bridge::mode(dark)});
        if let Some(workspace) = workspace {
            body["workspaceId"] = json!(workspace.id);
        }
        body
    }

    fn resolve(&self, base: &str, path: &str, dark: bool, locale: Option<&str>) -> Option<Launch> {
        if !path.starts_with("/v1/plugins/") {
            return None;
        }
        let base = Url::parse(base).ok()?;
        let mut url = base.join(path).ok()?;
        if !location::is_web(&url)
            || base.origin() != url.origin()
            || url.fragment().is_some()
            || &url[url::Position::BeforePath..] != path
        {
            return None;
        }
        let secret = match self {
            Self::Pane { .. } => {
                if url.query().is_some() {
                    return None;
                }
                url.path()
                    .strip_prefix("/v1/plugins/panes/")?
                    .strip_suffix('/')?
                    .to_owned()
            }
            Self::App { view, .. } => {
                let encoded = url.path().strip_prefix("/v1/plugins/apps/")?;
                if encoded.contains('/')
                    || percent_encoding::percent_decode_str(encoded)
                        .decode_utf8()
                        .ok()?
                        != *view
                {
                    return None;
                }
                url.query()?.strip_prefix("token=")?.to_owned()
            }
        };
        if !valid_token(&secret) {
            return None;
        }

        {
            let (mode, modes) = match self {
                Self::App { mode, host, .. } => (mode.name(), host.names(*mode)),
                _ => ("fullscreen", "fullscreen"),
            };
            let mut display = url.query_pairs_mut();
            display
                .append_pair("theme", bridge::mode(dark))
                .append_pair("displayMode", mode)
                .append_pair("modes", modes)
                .append_pair("platform", "desktop")
                .append_pair("maxHeight", &display::MAX_HEIGHT.to_string());
            if let Some(locale) = locale {
                display.append_pair("locale", &locale.replace('_', "-"));
            }
        }
        Some(Launch {
            url,
            plugin: self.clone(),
            secret,
            mount: None,
        })
    }
}

pub fn valid_plugin_pane(id: &str, kind: &str) -> bool {
    valid_id(id) && valid_id(kind)
}

fn valid_id(id: &str) -> bool {
    !id.trim().is_empty() && !matches!(id, "." | "..") && !id.contains(char::is_control)
}

fn valid_token(value: &str) -> bool {
    !matches!(value, "" | "." | "..")
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

impl Launch {
    pub fn is_frame(&self, target: &Url) -> bool {
        if self.mount.is_some()
            || !location::is_web(target)
            || target.scheme() != self.url.scheme()
            || target.port() != self.url.port()
        {
            return false;
        }
        let host = match self.url.host_str() {
            Some("127.0.0.1") => Some("localhost"),
            Some("localhost") => Some("127.0.0.1"),
            other => other,
        };
        if target.host_str() != host {
            return false;
        }
        let Some(path) = target.path().strip_suffix("/frame") else {
            return false;
        };
        match self.plugin {
            Plugin::Pane { .. } => path
                .strip_prefix("/v1/plugins/panes/")
                .is_some_and(valid_token),
            Plugin::App { .. } => path == self.url.path(),
        }
    }

    pub fn is_shell(&self, target: &Url) -> bool {
        location::is_web(target)
            && target.origin() == self.url.origin()
            && target.path() == self.url.path()
            && target.query() == self.url.query()
    }

    pub(crate) fn contains_secret(&self, text: &str) -> bool {
        crate::privacy::sensitive(text)
            || crate::privacy::reflects(text, &self.secret)
            || crate::privacy::reflects(&text.to_ascii_lowercase(), "token=")
            || self
                .mount
                .as_ref()
                .is_some_and(|mount| mount.contains_capability(text))
    }

    pub fn external(&self, value: &str) -> Option<Url> {
        if value.len() > 8192 || self.contains_secret(value) || value.contains(char::is_control) {
            return None;
        }
        let url = Url::parse(value).ok()?;
        match url.scheme() {
            "mailto" if url.has_host() || url.path().is_empty() => None,
            "mailto" => Some(url),
            _ if url.origin() != self.url.origin() && location::shareable(&url) => Some(url),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests;
