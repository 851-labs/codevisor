use super::*;
use crate::{
    diagnostics::{OMITTED, diagnostic_line},
    routes::{Host, valid_id},
};
use anyhow::ensure;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Service {
    Harness,
    Plugin,
}

#[derive(Clone)]
struct Issue {
    service: Service,
    host: Host,
    key: String,
    report: Value,
}

#[derive(Deserialize)]
struct Receipt {
    #[serde(rename = "published")]
    _published: Vec<String>,
    #[serde(rename = "applied")]
    _applied: Vec<String>,
    #[serde(rename = "removed")]
    _removed: Vec<String>,
    #[serde(default)]
    blocked: Vec<Blocked>,
}

#[derive(Deserialize)]
struct Blocked {
    id: String,
}

enum Outcome {
    Changed,
    Applied,
    Pending,
}

impl Outcome {
    fn finish(pane: &mut SettingsPane, outcome: Self, cx: &mut Context<SettingsPane>) {
        let message = match outcome {
            Self::Changed => {
                pane.leave_form();
                pane.focus_pending = true;
                pane.scroll = gpui::ScrollHandle::new();
                pane.reload(cx);
                pane.error = Some(
                    "The machine or reported issue changed. Check the latest status and try again."
                        .into(),
                );
                return;
            }
            Self::Pending => "Sync finished. This item still needs attention.",
            Self::Applied => "Sync requested. Check the latest status on this machine.",
        };
        pane.saved(cx);
        pane.message = Some(message.into());
    }
}

impl Service {
    pub(super) fn readiness(self) -> &'static str {
        match self {
            Self::Harness => "/v1/sync/harness-readiness",
            Self::Plugin => "/v1/sync/mcp-readiness",
        }
    }

    fn endpoint(self) -> &'static str {
        match self {
            Self::Harness => "/v1/sync/harnesses/reconcile",
            Self::Plugin => "/v1/sync/mcps/reconcile",
        }
    }

    pub(super) fn current<'a>(
        self,
        readiness: &'a Readiness,
        id: &str,
        key: &str,
    ) -> Option<&'a Value> {
        let entry = readiness.0.get(id)?;
        let (list, field) = match self {
            Self::Harness => ("harnesses", "id"),
            Self::Plugin => ("servers", "name"),
        };
        let mut rows = entry[list]
            .as_array()?
            .iter()
            .filter(|row| row[field] == key);
        let first = rows.next()?;
        rows.next().is_none().then_some(first)
    }

    fn reason(self, report: &Value) -> Option<String> {
        let fallback = match (self, report["state"].as_str()?) {
            (Self::Harness, "blocked") => "Couldn’t sync this harness.",
            (Self::Harness, "signInRequired") => {
                "This machine has no signed-in account for this harness. Sign in to use it here."
            }
            (Self::Plugin, "blocked") => "Couldn’t sync this plugin.",
            _ => return None,
        };
        let text = report["reason"].as_str().unwrap_or_default().trim();
        if text.is_empty() {
            return Some(fallback.to_owned());
        }
        if text.len() > 4096
            || text.contains("PRIVATE KEY-----")
            || text
                .chars()
                .any(|ch| matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        {
            return Some(OMITTED.to_owned());
        }
        let lines = text.lines().map(diagnostic_line).collect::<Vec<_>>();
        if lines.iter().any(|line| line == OMITTED) {
            return Some(OMITTED.to_owned());
        }
        let message = lines.join("\n");
        Some(if message.trim().is_empty() {
            fallback.to_owned()
        } else {
            message
        })
    }

    fn scope(self) -> &'static str {
        match self {
            Self::Harness => {
                "Retry applies all pending harness changes on this machine. It can install or uninstall harnesses."
            }
            Self::Plugin => {
                "Retry applies all pending plugin changes on this machine. It can add, change or remove plugins."
            }
        }
    }

    pub fn explain(
        self,
        line: Div,
        ui: &Ui,
        host: &Host,
        key: &str,
        title: &str,
        report: Option<&Value>,
    ) -> Div {
        let Some(report) = report.filter(|_| valid_id(key) && host.connected()) else {
            return line;
        };
        let Some(reason) = self.reason(report) else {
            return line;
        };
        let issue = Issue {
            service: self,
            host: host.clone(),
            key: key.to_owned(),
            report: report.clone(),
        };
        let title = format!("{title} on {}", host.name);
        let label = format!("Review {title}");
        let action = Action::edit(move || {
            let retry = issue.retry();
            Form::new(title.clone(), "Retry", move |_| Ok(retry.clone()))
                .field(
                    Field::new("problem", "Reported issue")
                        .help(reason.clone())
                        .info(""),
                )
                .note(self.scope())
                .extra(
                    "Copy",
                    Action::copy(reason.clone(), "Copied the reported issue."),
                )
        });
        line.child(
            ui.button(
                format!("issue-{}-{}-{key}", host.id.len(), host.id),
                "Why?",
                action,
            )
            .ghost()
            .disabled(ui.busy())
            .accessibility_label(label),
        )
    }
}

impl Issue {
    fn retry(&self) -> Action {
        let original = self.clone();
        Action::with_client(move |pane, source, cx| {
            let current = original.clone();
            pane.run(
                cx,
                async move { current.reconcile(&source).await },
                Outcome::finish,
            );
        })
    }

    async fn reconcile(&self, source: &Client) -> Result<Outcome> {
        let host = &self.host;
        if !host.connected() || !host.belongs_to(source.connection_id()) {
            return Ok(Outcome::Changed);
        }
        if !host.current() {
            source.verify_connection().await?;
        }
        let (roster, verified) = host.recheck().await?;
        let client = verified.client;
        ensure!(!client.is_runner(), "Unexpected runner");
        if !roster
            .machines()
            .any(|machine| machine.id == host.id && machine.name == host.name)
        {
            return Ok(Outcome::Changed);
        }
        let latest = client.get::<Readiness>(self.service.readiness()).await?;
        if self.service.current(&latest, &host.id, &self.key) != Some(&self.report) {
            return Ok(Outcome::Changed);
        }
        client.verify_connection().await?;
        if !host.connected() {
            return Ok(Outcome::Changed);
        }
        let receipt: Receipt = client.post(self.service.endpoint(), &json!({})).await?;
        ensure!(host.connected(), "Disconnected during sync");
        if receipt.blocked.iter().any(|item| item.id == self.key) {
            return Ok(Outcome::Pending);
        }
        Ok(Outcome::Applied)
    }
}

#[cfg(test)]
mod tests;
