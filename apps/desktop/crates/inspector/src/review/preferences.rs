use super::{Scope, Viewed};
use desktop_core::{navigation::Pane, segment};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// Swift's ReviewPanePreferences plus opaque fields such as the desktop
/// client's file target. A metadata PATCH replaces the entire JSON string.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Preferences {
    pub mode: Scope,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    pub viewed: Viewed,
    #[serde(flatten)]
    extra: BTreeMap<String, Value>,
}

impl Preferences {
    pub fn new(mode: Scope) -> Self {
        Self {
            mode,
            ..Self::default()
        }
    }

    fn decode(metadata: Option<&str>, fallback: Scope) -> Self {
        let Some(mut raw) = metadata.and_then(|value| serde_json::from_str::<Value>(value).ok())
        else {
            return Self::new(fallback);
        };
        if let Some(fields) = raw.as_object_mut() {
            if fields.get("mode").is_none_or(Value::is_null) {
                fields.insert("mode".into(), json!(fallback));
            }
            if fields.get("viewed").is_some_and(Value::is_null) {
                fields.remove("viewed");
            }
        }
        serde_json::from_value(raw).unwrap_or_else(|_| Self::new(fallback))
    }

    pub fn same_comparison(&self, other: &Self) -> bool {
        self.mode == other.mode && self.base == other.base
    }

    // Keep only local intent on top of a newer server record. In particular,
    // never copy all local marks back over marks from another client.
    fn merge(&mut self, previous: &Self, local: &Self) {
        if !local.same_comparison(previous) {
            self.mode = local.mode;
            self.base.clone_from(&local.base);
        }
        for (path, value) in &local.viewed.0 {
            if previous.viewed.0.get(path) != Some(value) {
                self.viewed.0.insert(path.clone(), value.clone());
            }
        }
        for path in previous.viewed.0.keys() {
            if !local.viewed.0.contains_key(path) {
                self.viewed.0.remove(path);
            }
        }
    }
}

pub(super) struct Binding {
    workspace: String,
    pane: String,
    revision: u64,
    fallback: Scope,
    confirmed: Preferences,
    sending: Option<Write>,
}

struct Write {
    submitted: Preferences,
    revision: u64,
    // Expected state after this write, rebased over each incoming revision.
    // Anything different in the editor was changed after submission.
    expected: Preferences,
}

impl Binding {
    pub fn bind(pane: &Pane, fallback: Scope) -> Option<Self> {
        if !is_review(pane) || pane.id.is_empty() || pane.workspace_id.is_empty() {
            return None;
        }
        Some(Self {
            workspace: pane.workspace_id.clone(),
            pane: pane.id.clone(),
            revision: pane.revision,
            fallback,
            confirmed: Preferences::decode(pane.metadata.as_deref(), fallback),
            sending: None,
        })
    }

    pub fn initial(&self) -> Preferences {
        self.confirmed.clone()
    }

    pub fn receive(&mut self, pane: &Pane, local: &Preferences) -> Option<Preferences> {
        if !self.matches(pane) || pane.revision <= self.revision {
            return None;
        }
        self.revision = pane.revision;
        let incoming = Preferences::decode(pane.metadata.as_deref(), self.fallback);
        let mut next = incoming.clone();
        match self.sending.as_mut() {
            Some(write) if write.submitted == incoming => {
                // The navigation event may arrive before the HTTP response.
                write.expected = incoming.clone();
                next = local.clone();
            }
            Some(write) => {
                next.merge(&self.confirmed, &write.expected);
                let expected = std::mem::replace(&mut write.expected, next.clone());
                next.merge(&expected, local);
            }
            None => next.merge(&self.confirmed, local),
        }
        self.confirmed = incoming;
        Some(next)
    }

    pub fn begin(&mut self, local: &Preferences) -> Option<(String, Value)> {
        if self.sending.is_some() || &self.confirmed == local {
            return None;
        }
        self.sending = Some(Write {
            submitted: local.clone(),
            revision: self.revision,
            expected: local.clone(),
        });
        let url = format!(
            "/v1/workspaces/{}/panes/{}",
            segment(&self.workspace),
            segment(&self.pane)
        );
        let metadata =
            serde_json::to_string(local).expect("review preferences contain only JSON values");
        Some((url, json!({"metadata":metadata})))
    }

    pub fn confirmed(&self, local: &Preferences) -> bool {
        &self.confirmed == local
    }

    pub fn validate(&self, pane: &Pane) -> anyhow::Result<()> {
        let accepted = self.sending.as_ref().is_some_and(|write| {
            self.matches(pane)
                && pane.revision > write.revision
                && Preferences::decode(pane.metadata.as_deref(), self.fallback) == write.submitted
        });
        anyhow::ensure!(accepted, "Unexpected review pane response");
        Ok(())
    }

    fn matches(&self, pane: &Pane) -> bool {
        is_review(pane) && self.workspace == pane.workspace_id && self.pane == pane.id
    }

    pub fn finish(&mut self) {
        self.sending = None;
    }
}

fn is_review(pane: &Pane) -> bool {
    pane.provider_id == "codevisor" && pane.pane_type == "review"
}

#[cfg(test)]
mod tests;
