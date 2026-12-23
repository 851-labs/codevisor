mod bridge;
mod relay;

use crate::location;
use desktop_core::{Client, ServerError, segment};
use serde::Deserialize;
use serde_json::json;
use url::Url;

pub use bridge::{Message, theme_script};

#[derive(Clone)]
pub enum Plugin {
    Pane { server: String, kind: String },
    App { view: String },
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
        // The server may include request context in error messages.
        match error
            .downcast_ref::<ServerError>()
            .map(|e| e.status.as_u16())
        {
            Some(404) => Self::Unavailable,
            _ => Self::Failed,
        }
    }
}

/// Only the engine and the navigation policy ever see this URL. In particular,
/// it must never be used as a tab label, fallback title or error detail.
#[derive(Clone)]
pub struct Launch {
    pub url: Url,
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
            return Ok(Self::App { view });
        }
        let server = provider
            .strip_prefix("plugin:")
            .filter(|id| valid_id(id))
            .ok_or(Failure::Missing)?;
        if !valid_id(&kind) {
            return Err(Failure::Missing);
        }
        Ok(Self::Pane {
            server: server.to_owned(),
            kind,
        })
    }

    fn token_path(&self) -> String {
        match self {
            Self::Pane { server, kind } => format!(
                "/v1/plugins/{}/panes/{}/token",
                segment(server),
                segment(kind)
            ),
            Self::App { view } => format!("/v1/plugins/apps/{}/token", segment(view)),
        }
    }

    pub async fn launch(&self, client: &Client, dark: bool) -> Result<Launch, Failure> {
        let body = if let Self::Pane { server, .. } = self {
            let installed: Vec<Installed> = client.get("/v1/mcps").await?;
            if !installed.iter().any(|item| &item.id == server) {
                return Err(Failure::Uninstalled);
            }
            json!({"themeMode": bridge::mode(dark)})
        } else {
            json!({})
        };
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

    fn resolve(&self, base: &str, path: &str, dark: bool, locale: Option<&str>) -> Option<Launch> {
        let base = Url::parse(base).ok()?;
        let mut url = base.join(path).ok()?;
        if !location::is_web(&url) || base.origin() != url.origin() || url.fragment().is_some() {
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
            Self::App { view } => {
                let encoded = url.path().strip_prefix("/v1/plugins/apps/")?;
                if encoded.contains('/') || decode(encoded)? != *view {
                    return None;
                }
                url.query()?.strip_prefix("token=")?.to_owned()
            }
        };
        if secret.is_empty()
            || !secret
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        {
            return None;
        }

        // Only advertise modes for which the pane can respond to the host.
        {
            let mut display = url.query_pairs_mut();
            display
                .append_pair("theme", bridge::mode(dark))
                .append_pair("displayMode", "fullscreen")
                .append_pair("modes", "fullscreen")
                .append_pair("platform", "desktop")
                .append_pair("maxHeight", "720");
            if let Some(locale) = locale {
                display.append_pair("locale", &locale.replace('_', "-"));
            }
        }
        Some(Launch {
            url,
            secret,
            mount: None,
        })
    }
}

fn decode(id: &str) -> Option<String> {
    url::form_urlencoded::parse(format!("id={id}").as_bytes())
        .next()
        .map(|(_, value)| value.into_owned())
}

fn valid_id(id: &str) -> bool {
    !id.trim().is_empty() && !matches!(id, "." | "..") && !id.contains(char::is_control)
}

impl Launch {
    pub fn is_shell(&self, target: &Url) -> bool {
        location::is_web(target)
            && target.origin() == self.url.origin()
            && target.path() == self.url.path()
            && target.query() == self.url.query()
    }

    fn contains_secret(&self, text: &str) -> bool {
        let sensitive = |value: &str| {
            location::contains_plugin_path(value)
                || value.contains(&self.secret)
                || self
                    .mount
                    .as_ref()
                    .is_some_and(|mount| mount.contains_capability(value))
                || value.to_ascii_lowercase().contains("token=")
        };
        if sensitive(text) {
            return true;
        }
        // A nested URL in a redirect or mailto body may have been escaped
        // by both the app and the containing page.
        text.split('&').filter(|s| s.contains('%')).any(|part| {
            let Some(decoded) = decode(part) else {
                return true;
            };
            sensitive(&decoded)
                || (decoded.contains('%')
                    && decode(&decoded).is_some_and(|inner| sensitive(&inner)))
        })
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
