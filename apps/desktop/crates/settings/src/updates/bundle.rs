use super::*;
use crate::lookup::Lookup;
use anyhow::ensure;

#[cfg(test)]
mod tests;

const CHANGED: &str =
    "The desktop app or machine changed. Review the current version before updating.";

#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Info {
    app_name: String,
    bundle_path: String,
    installed_version: Option<String>,
    latest_version: Option<String>,
    update_available: bool,
}

#[derive(Clone)]
pub(crate) struct BundledApp {
    info: Info,
    host: Host,
    harness: String,
}

#[derive(Deserialize)]
struct Receipt {
    accepted: bool,
}

fn label(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && value.trim() == value
        && !value.contains(|c: char| c.is_control() || matches!(c,
            '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
        ))
}

impl Info {
    fn valid(&self) -> bool {
        let Some(path) = self.bundle_path.strip_prefix('/') else {
            return false;
        };
        label(&self.app_name)
            && self.bundle_path.len() <= 4096
            && path
                .split('/')
                .all(|part| label(part) && !matches!(part, "." | ".."))
            && path
                .rsplit('/')
                .next()
                .and_then(|name| name.strip_suffix(".app"))
                == Some(self.app_name.as_str())
            && self.installed_version.as_deref().is_none_or(label)
            && self.latest_version.as_deref().is_none_or(label)
    }

    fn update(&self) -> Option<(&str, &str)> {
        let installed = self.installed_version.as_deref()?;
        let latest = self.latest_version.as_deref()?;
        (self.update_available && installed != latest && self.valid())
            .then_some((installed, latest))
    }

    fn matches(&self, fresh: &Self) -> bool {
        self == fresh && self.update().is_some()
    }

    fn summary(&self) -> String {
        if let Some((installed, latest)) = self.update() {
            return format!("{installed} → {latest} available");
        }
        match (&self.installed_version, &self.latest_version) {
            (None, _) => "Version unknown".into(),
            (Some(installed), None) => format!("{installed} · Latest version unavailable"),
            (Some(installed), _) if self.update_available => {
                format!("{installed} · Update status unavailable")
            }
            (Some(installed), Some(_)) => format!("{installed} · Up to date"),
        }
    }

    async fn load(client: &Client, harness: &str) -> Result<Self> {
        let info = client.get::<Self>(&endpoint(harness)).await?;
        ensure!(info.valid(), "Invalid desktop app details");
        Ok(info)
    }
}

fn endpoint(id: &str) -> String {
    format!("/v1/harnesses/{}/bundled-app", segment(id))
}

impl UpdateRoutes {
    pub(crate) fn bundled_app(
        &self,
        client: &Client,
        id: &str,
        cx: &mut Context<SettingsPane>,
    ) -> Option<Lookup<Option<BundledApp>>> {
        if client.is_runner() || !routes::valid_id(id) || id.starts_with("custom:") {
            return None;
        }
        let scope = self.scope(client).ok()?;
        let harness = id.to_owned();
        Some(Lookup::start(cx, async move {
            let client = scope.source.client()?;
            let info = match Info::load(&client, &harness).await {
                Err(error)
                    if error
                        .downcast_ref::<desktop_core::ServerError>()
                        .is_some_and(|e| matches!(e.status.as_u16(), 404 | 501)) =>
                {
                    return Ok(None);
                }
                result => result?,
            };
            client.verify_connection().await?;
            let directory = scope.directory().await?;
            let host = directory.target(&scope.source).await.verified()?;
            ensure!(
                host.current() && host.sandbox.is_none() && label(&host.name),
                "Machine unavailable"
            );
            Ok(Some(BundledApp {
                info,
                host,
                harness,
            }))
        }))
    }
}

impl BundledApp {
    fn current(&self, client: &Client, page: &Page) -> bool {
        matches!(page, Page::Harness(id) if id == &self.harness)
            && self.host.sandbox.is_none()
            && self.host.current()
            && self
                .host
                .client()
                .is_ok_and(|host| host.connection_id() == client.connection_id())
    }

    pub(crate) fn row(&self, path: Option<&str>, ui: &Ui) -> Option<Div> {
        if !self.current(ui.pane.client()?, &ui.pane.history.current) {
            return None;
        }
        let info = &self.info;
        let bundled = path.is_some_and(|p| {
            p.strip_prefix(&info.bundle_path)
                .is_some_and(|suffix| suffix.starts_with("/Contents/"))
        });
        let title = if bundled {
            format!("Bundled with {}", info.app_name)
        } else {
            format!("Also bundled with {}", info.app_name)
        };
        let row = ui.line(title, info.summary());
        Some(row.when_some(self.review(), |row, action| {
            row.child(ui.button(
                "update-bundled-app",
                format!("Update {}…", info.app_name),
                action,
            ))
        }))
    }

    fn review(&self) -> Option<Action> {
        let (from, to) = self.info.update()?;
        let name = &self.info.app_name;
        let title = format!("Update {name} on {}?", self.host.name);
        let detail = format!(
            "{from} → {to}\n{}\n\nThe machine checks its update feed again and replaces this app with the latest version. Reopen the app to use the new version.",
            self.info.bundle_path
        );
        let target = self.clone();
        Some(
            Action::with_client(move |pane, client, cx| {
                if !target.current(&client, &pane.history.current) {
                    pane.error = Some(CHANGED.into());
                    return;
                }
                let job = target.clone();
                let check = target.clone();
                pane.run(
                    cx,
                    async move { Ok(job.start().await) },
                    move |pane, result, cx| {
                        if !check.current(&client, &pane.history.current) {
                            pane.error = Some("Reconnect to check the app update.".into());
                            return;
                        }
                        match result {
                            Ok(()) => pane.saved(cx),
                            Err(message) => {
                                pane.reload(cx);
                                pane.error = Some(message);
                            }
                        }
                    },
                );
            })
            .review(title, detail, "Update"),
        )
    }

    async fn start(&self) -> Result<(), String> {
        let client = self.host.recheck().await.map_err(|_| CHANGED)?;
        client.verify_connection().await.map_err(|_| CHANGED)?;
        let (app, catalog) = tokio::join!(
            Info::load(&client, &self.harness),
            harness::list(&client, false),
        );
        if !app.is_ok_and(|info| self.info.matches(&info))
            || !catalog.is_ok_and(|rows| rows.iter().any(|h| h.permits_app_update(&self.harness)))
        {
            return Err(CHANGED.into());
        }
        let client = self.host.ready_client(false).await?;
        let receipt = client
            .post::<Receipt>(&format!("{}/update", endpoint(&self.harness)), &json!({}))
            .await
            .map_err(|error| action::failure(&error, "start the app update"))?;
        if !receipt.accepted {
            return Err("The machine did not start the app update. Refresh and try again.".into());
        }
        Ok(())
    }
}
