use super::*;
use anyhow::ensure;
use desktop_core::sync::HarnessNotice;
use status::{Phase, Run, Subject};

const CATALOG: &str = "/v1/harnesses?include=lifecycle";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Harness {
    id: String,
    name: String,
    update_info: Option<HarnessVersion>,
    lifecycle: Option<Lifecycle>,
    settings: Option<Settings>,
    readiness: Option<Readiness>,
    #[serde(default, rename = "auth", deserialize_with = "notice")]
    notice: Option<HarnessNotice>,
}

fn notice<'de, D: serde::Deserializer<'de>>(decoder: D) -> Result<Option<HarnessNotice>, D::Error> {
    let mut auth = serde_json::Value::deserialize(decoder)?;
    Ok(auth
        .get_mut("notice")
        .and_then(|value| serde_json::from_value(value.take()).ok()))
}

#[derive(Deserialize)]
struct Settings {
    global: Option<Preference>,
}

#[derive(Deserialize)]
struct Preference {
    installed: Option<bool>,
}

#[derive(Deserialize)]
struct Readiness {
    state: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Lifecycle {
    phase: String,
    failed_phase: Option<String>,
    target_version: Option<String>,
    error: Option<String>,
}

impl Harness {
    pub(super) fn permits_app_update(&self, id: &str) -> bool {
        self.id == id
            && self
                .lifecycle
                .as_ref()
                .is_none_or(|life| matches!(life.phase.as_str(), "idle" | "failed"))
    }

    fn listed(&self) -> bool {
        if self.id.starts_with("custom:") {
            return false;
        }
        if let Some(installed) = self
            .settings
            .as_ref()
            .and_then(|s| s.global.as_ref())
            .and_then(|g| g.installed)
        {
            return installed;
        }
        self.readiness.as_ref().is_some_and(|r| r.state == "ready")
            || self.update_info.as_ref().is_some_and(|info| {
                info.version.installed_version.is_some() || info.version.update_available
            })
    }

    fn phase(&self, run: Option<&Run>) -> Phase {
        let lifecycle = self.lifecycle.as_ref();
        let phase = lifecycle.map(|l| l.phase.as_str());
        if let Some(lifecycle) = lifecycle
            && phase == Some("failed")
            && matches!(lifecycle.failed_phase.as_deref(), None | Some("updating"))
        {
            return Phase::failed(lifecycle.error.as_deref(), "The update failed.");
        }
        let updating = matches!(phase, Some("pendingUpdate" | "updating" | "installing"));
        if let Some(message) = run.and_then(|r| r.harness_status(&self.id, updating)) {
            return Phase::working(message, None);
        }
        if updating {
            let message = lifecycle
                .and_then(|l| l.target_version.as_ref())
                .map_or_else(|| "Updating…".into(), |v| format!("Updating to {v}…"));
            return Phase::working(message, None);
        }
        if phase == Some("uninstalling") {
            return Phase::working("Uninstalling…", None);
        }
        Phase::Idle
    }

    pub fn component(self, run: Option<&Run>) -> Option<Component> {
        let phase = self.phase(run);
        if !self.listed() && !phase.active() {
            return None;
        }
        let component = Component {
            title: self.name,
            subject: Subject::Harness(self.id),
            version: self
                .update_info
                .map(|info| info.version)
                .unwrap_or_default(),
            phase,
        };
        component.visible().then_some(component)
    }
}

impl State {
    pub fn apply_harnesses(&mut self, rows: Vec<Harness>) {
        for mut row in rows {
            if let Some(notice) = row.notice.take() {
                self.harness_notices.push(notice);
            }
            if row.listed()
                && let Some(checked) = row
                    .update_info
                    .as_ref()
                    .and_then(|info| info.checked_at.as_ref())
                && self
                    .checked_at
                    .as_ref()
                    .is_none_or(|latest| checked > latest)
            {
                self.checked_at = Some(checked.clone());
            }
            if let Some(component) = row.component(self.run.as_ref()) {
                self.harnesses.push(component);
            }
        }
    }
}

fn catalog(rows: Vec<Harness>) -> Result<Vec<Harness>> {
    let mut ids = std::collections::HashSet::new();
    ensure!(
        rows.iter()
            .all(|h| routes::valid_id(&h.id) && ids.insert(h.id.to_lowercase())),
        "Invalid harness list"
    );
    Ok(rows)
}

pub(super) async fn list(client: &Client, sandbox: bool) -> Result<Vec<Harness>> {
    if sandbox {
        return Ok(Vec::new());
    }
    catalog(client.get(CATALOG).await?)
}

pub(super) async fn check(
    host: Option<&Host>,
    rows: Result<Vec<Harness>>,
    run: Option<&Run>,
    force: bool,
) -> Result<Vec<Harness>> {
    let rows = rows?;
    let Some(host) = host.filter(|h| force && h.sandbox.is_none()) else {
        return Ok(rows);
    };
    let ids: Vec<_> = rows
        .iter()
        .filter(|h| h.listed() && !h.phase(run).active())
        .map(|h| &h.id)
        .collect();
    if ids.is_empty() {
        return Ok(rows);
    }
    let client = host.recheck().await?;
    let checked = client
        .post("/v1/harnesses/check-updates", &json!({"harnessIds":ids}))
        .await?;
    catalog(checked)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::updates::tests::decode;

    #[test]
    fn notices_survive_hidden_rows_and_invalid_auth_does_not_hide_other_updates() {
        let mut state = State::default();
        let rows = decode(json!([
            {"id":"hidden", "name":"First","settings":{"global":{"installed":false}},
                "auth":{"notice":{"id":"n1","message":"Your account changed."}}},
            {"id":"bad","name":"Second","auth":{"notice":{"id":"n1"}}},
            {"id":"other","name":"Third","auth":false},
            {"id":"fourth","name":"Fourth","auth":null},
            {"id":"legacy","name":"Fifth"}
        ]));
        state.apply_harnesses(catalog(rows).unwrap());
        assert_eq!(state.harness_notices.len(), 1);
        assert_eq!(state.harness_notices[0].id, "n1");
        assert_eq!(state.harness_notices[0].message, "Your account changed.");
        assert!(state.notices.is_empty());
    }

    #[test]
    fn ambiguous_or_invalid_ids_cannot_be_used_for_update_checks() {
        let row = |id: &str| {
            decode(json!({
                "id":id, "name":"Tool", "settings":{"global":{"installed":true}}
            }))
        };
        for id in [
            "",
            " ",
            ".",
            "..",
            "tool/other",
            "tool\\other",
            "tool|other",
            "TOOL",
        ] {
            assert!(catalog(vec![row("tool"), row(id)]).is_err());
        }
        assert!(catalog(vec![row("tool"), row("other")]).is_ok());
    }
}
