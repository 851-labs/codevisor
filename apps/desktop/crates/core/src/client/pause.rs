use super::Client;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use tokio::sync::watch;
use uuid::Uuid;

#[derive(Default, Deserialize, PartialEq, Eq)]
#[serde(from = "Drain")]
pub struct UpdatePause(Scope);

#[derive(Default, PartialEq, Eq)]
enum Scope {
    #[default]
    Ready,
    Server,
    Harnesses(HashMap<String, String>),
    Resuming(HashSet<Uuid>),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Drain {
    state: State,
    #[serde(rename = "remaining")]
    _remaining: u64,
    paused_session_ids: Option<Vec<String>>,
    harness_ids: Option<Vec<String>>,
    harness_names: Option<HashMap<String, String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum State {
    Idle,
    Draining,
    Drained,
}

impl From<Drain> for UpdatePause {
    fn from(drain: Drain) -> Self {
        if matches!(drain.state, State::Idle) {
            let sessions = drain
                .paused_session_ids
                .unwrap_or_default()
                .into_iter()
                .filter_map(|id| Uuid::parse_str(&id).ok())
                .collect::<HashSet<_>>();
            return if sessions.is_empty() {
                Self::default()
            } else {
                Self(Scope::Resuming(sessions))
            };
        }
        let Some(ids) = drain.harness_ids else {
            return Self(Scope::Server);
        };
        let names = drain.harness_names.unwrap_or_default();
        let harnesses = ids
            .into_iter()
            .filter(|id| !id.is_empty())
            .map(|id| {
                let name = names
                    .get(&id)
                    .cloned()
                    .filter(|name| !name.trim().is_empty())
                    .unwrap_or_else(|| id.clone());
                (id, name)
            })
            .collect::<HashMap<_, _>>();
        if harnesses.is_empty() {
            Self::default()
        } else {
            Self(Scope::Harnesses(harnesses))
        }
    }
}

impl UpdatePause {
    pub fn subject(&self, session: Option<&str>, harness: &str) -> Option<&str> {
        match &self.0 {
            Scope::Ready => None,
            Scope::Server => Some("Codevisor"),
            Scope::Harnesses(names) => names.get(harness).map(String::as_str),
            Scope::Resuming(ids) => ids
                .contains(&Uuid::parse_str(session?).ok()?)
                .then_some("Codevisor"),
        }
    }

    pub(crate) fn active(&self) -> bool {
        !matches!(self.0, Scope::Ready)
    }

    pub(crate) fn publish(self, channel: &watch::Sender<Self>) {
        channel.send_if_modified(|previous| {
            if *previous == self {
                return false;
            }
            *previous = self;
            true
        });
    }
}

impl Client {
    pub(crate) fn pause_channel(&self) -> &watch::Sender<UpdatePause> {
        &self.0.pause
    }

    pub fn update_pauses(&self) -> watch::Receiver<UpdatePause> {
        self.0.pause.subscribe()
    }

    pub fn updating(&self, session: Option<&str>, harness: &str) -> Option<String> {
        self.0
            .pause
            .borrow()
            .subject(session, harness)
            .map(str::to_owned)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn pause(value: serde_json::Value) -> UpdatePause {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn scope_uses_the_persisted_harness_and_names_only_affected_providers() {
        let scoped = pause(json!({
            "state":"drained","remaining":0,
            "harnessIds":["codex","claude","pi","codex"],
            "harnessNames":{"codex":"Codex","claude":" ","other":"Not affected"}
        }));
        assert_eq!(scoped.subject(None, "codex"), Some("Codex"));
        assert_eq!(scoped.subject(Some("existing"), "claude"), Some("claude"));
        assert_eq!(scoped.subject(None, "pi"), Some("pi"));
        assert_eq!(scoped.subject(None, "other"), None);
        assert_eq!(scoped.subject(None, ""), None);
        assert!(!pause(json!({"state":"draining","remaining":1,"harnessIds":[]})).active());
    }

    #[test]
    fn only_this_connection_and_only_a_change_in_scope_wakes_observers() {
        let connect = || Client::new("http://127.0.0.1:31415", None).unwrap();
        let first = connect();
        let peer = connect();
        let copy = first.clone();
        let mut changes = copy.update_pauses();
        pause(json!({"state":"draining","remaining":5})).publish(first.pause_channel());
        assert!(changes.has_changed().unwrap());
        assert!(changes.borrow_and_update().active());
        assert_eq!(copy.updating(None, "codex").as_deref(), Some("Codevisor"));
        assert_eq!(peer.updating(None, "codex"), None);
        pause(json!({"state":"drained","remaining":0})).publish(first.pause_channel());
        assert!(!changes.has_changed().unwrap());
        pause(json!({"state":"idle","remaining":0})).publish(first.pause_channel());
        assert!(changes.has_changed().unwrap());
        assert_eq!(copy.updating(None, "codex"), None);
    }
}
