use super::{Scope, Viewed, paths};
use desktop_core::{navigation::Pane, segment};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(super) struct Preferences {
    pub mode: Scope,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub viewed: Viewed,
    #[serde(flatten)]
    extra: BTreeMap<String, Value>,
}

impl Preferences {
    pub fn new(path: Option<String>) -> Self {
        let mode = if path.is_some() {
            Scope::Uncommitted
        } else {
            Scope::Branch
        };
        Self {
            path,
            ..Self::decode(None, mode, "")
        }
    }

    fn decode(metadata: Option<&str>, fallback: Scope, cwd: &str) -> Self {
        let mut fields: BTreeMap<String, Value> = metadata
            .and_then(|value| serde_json::from_str(value).ok())
            .unwrap_or_default();
        fields.insert("schemaVersion".into(), json!(1));
        Self {
            mode: take(&mut fields, "mode").unwrap_or(fallback),
            base: take(&mut fields, "base"),
            path: take::<String>(&mut fields, "path").and_then(|path| target(cwd, &path)),
            viewed: take(&mut fields, "viewed").unwrap_or_default(),
            extra: fields,
        }
    }

    pub fn metadata(&self) -> String {
        serde_json::to_string(self).expect("review preferences contain only JSON values")
    }

    pub fn same_comparison(&self, other: &Self) -> bool {
        self.mode == other.mode && self.base == other.base
    }

    fn merge(&mut self, previous: &Self, local: &Self) {
        if local.path != previous.path {
            self.path.clone_from(&local.path);
        }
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

fn take<T: DeserializeOwned>(fields: &mut BTreeMap<String, Value>, key: &str) -> Option<T> {
    serde_json::from_value(fields.remove(key)?).ok()
}

pub(super) fn target(cwd: &str, path: &str) -> Option<String> {
    if path.is_empty() || path.contains('\0') || crate::FilePane::same_path(cwd, path) {
        return None;
    }
    let path = paths::absolute(cwd, path);
    let windows = paths::windows(&path);
    let separator = |c| c == '/' || windows && c == '\\';
    if path.ends_with(separator) || path.split(separator).any(|part| matches!(part, "." | "..")) {
        return None;
    }
    (path.starts_with('/') || windows).then_some(path)
}

pub(super) struct Binding {
    workspace: String,
    pane: String,
    revision: u64,
    fallback: Scope,
    cwd: String,
    runner: bool,
    confirmed: Preferences,
    sending: Option<Write>,
}

struct Write {
    submitted: Preferences,
    revision: u64,
    expected: Preferences,
}

impl Binding {
    pub fn bind(pane: &Pane, fallback: Scope, cwd: &str, runner: bool) -> Option<Self> {
        if !is_review(pane) || pane.id.is_empty() || pane.workspace_id.is_empty() {
            return None;
        }
        Some(Self {
            workspace: pane.workspace_id.clone(),
            pane: pane.id.clone(),
            revision: pane.revision,
            fallback,
            cwd: cwd.to_owned(),
            runner,
            confirmed: Preferences::decode(pane.metadata.as_deref(), fallback, cwd),
            sending: None,
        })
    }

    pub fn initial(&self) -> Preferences {
        self.confirmed.clone()
    }

    pub fn receive(&mut self, pane: &Pane, local: &Preferences) -> Option<Preferences> {
        if self.runner || !self.matches(pane) || pane.revision <= self.revision {
            return None;
        }
        self.revision = pane.revision;
        let incoming = Preferences::decode(pane.metadata.as_deref(), self.fallback, &self.cwd);
        let mut next = incoming.clone();
        match self.sending.as_mut() {
            Some(write) if write.submitted == incoming => {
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
        if self.runner || self.sending.is_some() || &self.confirmed == local {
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
        Some((url, json!({"metadata":local.metadata()})))
    }

    pub fn confirmed(&self, local: &Preferences) -> bool {
        &self.confirmed == local
    }

    pub fn validate(&self, pane: &Pane) -> anyhow::Result<()> {
        let accepted = self.sending.as_ref().is_some_and(|write| {
            self.matches(pane)
                && pane.revision > write.revision
                && Preferences::decode(pane.metadata.as_deref(), self.fallback, &self.cwd)
                    == write.submitted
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
