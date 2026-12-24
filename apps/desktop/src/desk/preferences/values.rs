use crate::profile::{Grouping, RowDetail, ServerState};
use desktop_core::preferences::{Changes, Preferences};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use uuid::Uuid;

pub(super) const PROJECTS: &str = "composer.favoriteProjects";
pub(super) const MODELS: &str = "composer.favoriteModels";
const GROUPING: &str = "sidebar.grouping";
const PINS: &str = "sidebar.pinnedWorkspaces";
const ORDERS: [(&str, &str); 2] = [
    ("machine:", "sidebar.machineOrder"),
    ("project:", "sidebar.projectOrder"),
];
const LEGACY: &str = "sidebar.rowDetails";
const WORKTREE: &str = "sidebar.rowDetail.worktree";

fn key(detail: RowDetail) -> &'static str {
    match detail {
        RowDetail::PullRequest => "sidebar.rowDetail.pullRequest",
        RowDetail::Machine => "sidebar.rowDetail.machine",
        RowDetail::Status => "sidebar.rowDetail.status",
        RowDetail::Project => "sidebar.rowDetail.project",
        RowDetail::Branch => "sidebar.rowDetail.branch",
        RowDetail::Handle => "sidebar.rowDetail.handle",
    }
}

fn swift(id: &str) -> String {
    Uuid::parse_str(id).map_or_else(
        |_| id.to_owned(),
        |id| id.hyphenated().to_string().to_ascii_uppercase(),
    )
}

fn local(id: &str) -> String {
    Uuid::parse_str(id).map_or_else(|_| id.to_owned(), |id| id.to_string())
}

#[derive(Default, PartialEq)]
pub(super) struct Values(BTreeMap<&'static str, Value>);

impl Values {
    pub fn sidebar(&mut self, state: &ServerState) {
        self.0.insert(GROUPING, json!(state.grouping));
        for detail in RowDetail::ALL {
            self.0
                .insert(key(detail), json!(state.row_details.contains(&detail)));
        }
        self.0
            .insert(PINS, strings(state.pinned.iter().map(|id| swift(id))));
        for (prefix, name) in ORDERS {
            let order = state
                .group_order
                .iter()
                .filter_map(|s| s.strip_prefix(prefix));
            self.0.insert(
                name,
                strings(order.map(|s| {
                    if prefix == "project:" {
                        swift(s)
                    } else {
                        s.to_owned()
                    }
                })),
            );
        }
    }

    pub fn favorites(&mut self, projects: &[String], models: Option<Value>) {
        self.0.insert(PROJECTS, json!(projects));
        if let Some(models) = models {
            self.0.insert(MODELS, models);
        }
    }

    pub fn record(
        &mut self,
        incoming: Self,
        known: &Preferences,
        edits: &mut Changes,
    ) -> anyhow::Result<()> {
        for (name, value) in incoming.0 {
            let Some(previous) = self.0.insert(name, value.clone()) else {
                continue;
            };
            if value == previous {
                continue;
            }
            let deleted_flag = (name == GROUPING || previous.is_boolean())
                && known.is_deleted(name)
                && !edits.pending(name);
            edits.record(name, (!deleted_flag).then_some(previous), Some(value))?;
        }
        Ok(())
    }
}

fn strings(iter: impl Iterator<Item = String>) -> Value {
    Value::Array(iter.map(Value::String).collect())
}

pub(super) struct Incoming<'a> {
    pub document: &'a Preferences,
    pub edits: &'a Changes,
}

impl Incoming<'_> {
    pub fn list(&self, name: &str) -> Option<Vec<String>> {
        if self.edits.pending(name) {
            return None;
        }
        if self.document.is_deleted(name) {
            return Some(Vec::new());
        }
        self.document
            .get(name)?
            .as_array()?
            .iter()
            .map(|s| s.as_str().map(String::from))
            .collect()
    }

    pub fn models(&self) -> Option<Value> {
        if self.edits.pending(MODELS) {
            return None;
        }
        if self.document.is_deleted(MODELS) {
            return Some(json!([]));
        }
        self.document.get(MODELS).cloned()
    }

    fn row(&self, detail: RowDetail) -> Option<bool> {
        let name = key(detail);
        let doc = self.document;
        if self.edits.pending(name) || doc.is_unsupported(name) {
            return None;
        }
        if let Some(value) = doc.get(name) {
            return value.as_bool();
        }
        let handle = detail == RowDetail::Handle;
        if handle && let Some(value) = doc.get(WORKTREE) {
            return value.as_bool();
        }
        if let Some(legacy) = doc.get(LEGACY).and_then(Value::as_array) {
            let current = json!(detail);
            return Some(
                legacy
                    .iter()
                    .any(|s| *s == current || (handle && s == "worktree")),
            );
        }
        (doc.is_deleted(name) || doc.is_deleted(LEGACY) || handle && doc.is_deleted(WORKTREE))
            .then_some(detail != RowDetail::Branch)
    }

    pub fn apply(&self, state: &mut ServerState) {
        if !self.edits.pending(GROUPING) {
            if let Some(value) = self.document.get(GROUPING)
                && let Ok(grouping) = serde_json::from_value(value.clone())
            {
                state.grouping = grouping;
            } else if self.document.is_deleted(GROUPING) {
                state.grouping = Grouping::default();
            }
        }
        for detail in RowDetail::ALL {
            match self.row(detail) {
                Some(true) => {
                    state.row_details.insert(detail);
                }
                Some(false) => {
                    state.row_details.remove(&detail);
                }
                None => {}
            }
        }
        if let Some(pins) = self.list(PINS) {
            state.pinned = pins.iter().map(|s| local(s)).collect();
        }
        for (prefix, name) in ORDERS {
            if let Some(order) = self.list(name) {
                state.group_order.retain(|s| !s.starts_with(prefix));
                state.group_order.extend(order.into_iter().map(|s| {
                    let id = if prefix == "project:" { local(&s) } else { s };
                    format!("{prefix}{id}")
                }));
            }
        }
    }
}

#[cfg(test)]
mod tests;
