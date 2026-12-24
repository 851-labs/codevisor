use super::working_chat;
use anyhow::{Context, Result, ensure};
use desktop_core::{Client, navigation::Session, segment};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

pub(super) const CHANGED: &str = "This chat changed. Review the current turn before closing it.";

#[derive(Deserialize)]
struct Detail {
    session: Session,
    items: Vec<Item>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    id: String,
    session_id: String,
    role: String,
    turn_id: Option<String>,
    is_generating: bool,
    sequence: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Turn {
    id: String,
    item: String,
    sequence: u64,
}

#[derive(Clone)]
pub(in crate::desk::workspace) struct Stop {
    client: Client,
    session: Session,
    turn: Option<Turn>,
}

impl Stop {
    pub(super) fn capture(client: Client, session: Session) -> Option<Self> {
        working_chat(&session).then_some(Self {
            client,
            session,
            turn: None,
        })
    }

    pub(super) fn matches(&self, other: &Self) -> bool {
        self.client.connection_id() == other.client.connection_id()
            && self.same_session(&other.session)
    }

    fn same_session(&self, current: &Session) -> bool {
        let session = &self.session;
        working_chat(current)
            && !session.id.is_empty()
            && session.id.eq_ignore_ascii_case(&current.id)
            && session.server_id.as_deref().is_some_and(|s| !s.is_empty())
            && session.server_id == current.server_id
            && session.created_at == current.created_at
            && session.agent_session_id == current.agent_session_id
            && session.sidebar_state_changed_at == current.sidebar_state_changed_at
            && session.latest_attention_sequence == current.latest_attention_sequence
    }

    fn current(&self, detail: Detail) -> Result<Turn> {
        ensure!(self.same_session(&detail.session), CHANGED);
        let item = detail.items.into_iter().next_back().context(CHANGED)?;
        ensure!(
            item.role == "assistant"
                && item.is_generating
                && !item.id.is_empty()
                && item.session_id.eq_ignore_ascii_case(&self.session.id),
            CHANGED
        );
        let turn = Turn {
            id: item
                .turn_id
                .filter(|id| !id.trim().is_empty())
                .context(CHANGED)?,
            item: item.id,
            sequence: item.sequence,
        };
        ensure!(
            self.turn.as_ref().is_none_or(|expected| *expected == turn),
            CHANGED
        );
        Ok(turn)
    }

    async fn read(&self) -> Result<Turn> {
        self.client.verify_connection().await?;
        let path = format!("/v1/sessions/{}", segment(&self.session.id));
        self.current(self.client.get(&path).await?)
    }

    pub(super) async fn arm(&mut self) -> Result<()> {
        self.turn = Some(self.read().await?);
        Ok(())
    }

    pub(super) async fn recheck(&self) -> Result<()> {
        ensure!(self.turn.is_some(), CHANGED);
        self.read().await?;
        Ok(())
    }

    pub(super) async fn cancel(&self) -> Result<()> {
        self.recheck().await?;
        let path = format!("/v1/sessions/{}/cancel", segment(&self.session.id));
        self.client
            .post::<Value>(&path, &json!({"clientActionId":Uuid::new_v4()}))
            .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn detail() -> Detail {
        serde_json::from_value(json!({
            "session":{"id":"side","serverId":"owner","projectId":"p","title":"Chat",
                "harnessId":"codex","createdAt":"then","agentSessionId":"agent",
                "sidebarState":"inProgress","sidebarStateChangedAt":"start","latestAttentionSequence":4},
            "items":[{"role":"assistant","sessionId":"side","id":"a","turnId":"run-1","sequence":5,"isGenerating":true}]
        })).unwrap()
    }

    fn armed() -> Stop {
        let client = Client::new("http://127.0.0.1:3000", None).unwrap();
        let mut stop = Stop::capture(client, detail().session).unwrap();
        stop.turn = Some(stop.current(detail()).unwrap());
        stop
    }

    #[test]
    fn a_new_turn_cannot_reuse_a_close_confirmation_even_without_a_sidebar_change() {
        let stop = armed();
        assert!(stop.current(detail()).is_ok());
        let mut later = detail();
        later.items[0].turn_id = Some("another".into());
        assert!(stop.current(later).is_err());
        let mut later = detail();
        later.items[0].sequence += 1;
        assert!(stop.current(later).is_err());
        let mut later = detail();
        later.session.sidebar_state_changed_at = Some("next".into());
        assert!(stop.current(later).is_err());
        let mut later = detail();
        later.session.latest_attention_sequence = Some(5);
        assert!(stop.current(later).is_err());
    }

    #[test]
    fn stopped_unbound_or_reassigned_turns_are_never_cancelled() {
        let stop = armed();
        let mut finished = detail();
        finished.items[0].is_generating = false;
        assert!(stop.current(finished).is_err());
        let mut different = detail();
        different.items[0].session_id = "another".into();
        assert!(stop.current(different).is_err());
        let mut missing = detail();
        missing.items[0].turn_id = None;
        assert!(stop.current(missing).is_err());
        let mut owned = detail();
        owned.session.created_by_agent_id = Some("parent".into());
        assert!(stop.current(owned).is_err());
        let mut other_server = detail();
        other_server.session.server_id = Some("other".into());
        assert!(stop.current(other_server).is_err());
        assert!(!stop.matches(&armed()));
        assert!(stop.matches(&stop.clone()));
    }
}
