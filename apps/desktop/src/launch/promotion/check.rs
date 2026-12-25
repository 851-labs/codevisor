use super::{Existing, Identity};
use anyhow::{Context, Result, ensure};
use desktop_core::{Client, navigation::Session, segment};
use serde::{Deserialize, de::IgnoredAny};
use std::fmt;

#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub(in crate::launch) enum State {
    Available,
    Received,
    Started,
}

#[derive(Debug)]
pub(in crate::launch) struct Started;

impl fmt::Display for Started {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("This conversation already started. Review your draft in the chat.")
    }
}

impl std::error::Error for Started {}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    session: Session,
    items: Vec<IgnoredAny>,
    conversation: Vec<IgnoredAny>,
    prompt_queue: Vec<IgnoredAny>,
    #[serde(default)]
    pending_plan_approval: bool,
    pending_question: Option<IgnoredAny>,
    goal: Option<Goal>,
}

#[derive(Deserialize)]
struct Goal {
    objective: String,
}

impl Snapshot {
    fn classify(
        &self,
        tab: &Existing,
        machine: &str,
        session: &str,
        prepared: bool,
        goal: Option<&str>,
    ) -> Result<State> {
        let info = &self.session;
        ensure!(
            info.id.eq_ignore_ascii_case(session)
                && info.server_id.as_deref() == Some(machine)
                && info.project_id.eq_ignore_ascii_case(&tab.project)
                && info
                    .workspace_id
                    .as_deref()
                    .is_some_and(|id| id.eq_ignore_ascii_case(&tab.workspace))
                && !info.is_archived,
            "The side chat changed. Reconnect before sending."
        );
        if prepared
            && self
                .goal
                .as_ref()
                .zip(goal)
                .is_some_and(|(current, expected)| {
                    !expected.is_empty() && current.objective.trim() == expected.trim()
                })
        {
            return Ok(State::Received);
        }
        let empty = self.items.is_empty()
            && self.conversation.is_empty()
            && self.prompt_queue.is_empty()
            && !self.pending_plan_approval
            && self.pending_question.is_none()
            && self.goal.is_none()
            && Existing::may_be_empty(info);
        Ok(
            if empty && (prepared || info.agent_session_id.as_deref() == Some("")) {
                State::Available
            } else {
                State::Started
            },
        )
    }
}

impl Existing {
    pub(crate) fn may_be_empty(session: &Session) -> bool {
        if session.is_archived
            || session.action_required
            || session.pending_plan_approval
            || session.has_unread_error
            || session.latest_attention_sequence.unwrap_or_default() != 0
        {
            return false;
        }
        match (session.sidebar_state.as_str(), session.unread_count) {
            ("" | "idle", 0) => true,
            ("unread", 1) => {
                session.agent_session_id.as_deref() == Some("")
                    && session.latest_attention_sequence == Some(0)
                    && session.last_seen_attention_sequence == Some(0)
            }
            _ => false,
        }
    }

    pub(in crate::launch) async fn check_session(
        &self,
        client: &Client,
        machine: &str,
        ids: &Identity,
        goal: Option<&str>,
    ) -> Result<State> {
        let session = ids
            .pending_session()
            .context("Missing side chat session.")?;
        let snapshot: Snapshot = client
            .get(&format!("/v1/sessions/{}", segment(session)))
            .await?;
        let state = snapshot.classify(self, machine, session, ids.created(), goal)?;
        if state == State::Started
            && ids.created()
            && goal.is_none()
            && desktop_chat::first_prompt_received(client, machine, session, ids.message()).await?
        {
            return Ok(State::Received);
        }
        Ok(state)
    }

    pub(in crate::launch) async fn require_empty(
        &self,
        client: &Client,
        machine: &str,
        ids: &Identity,
    ) -> Result<()> {
        match self.check_session(client, machine, ids, None).await? {
            State::Available => Ok(()),
            _ => Err(Started.into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn snapshot() -> Value {
        json!({"session":{"id":"chat","serverId":"server","workspaceId":"w","projectId":"p",
            "harnessId":"test","agentSessionId":"","sidebarState":"idle","title":"New Chat","createdAt":"then"},
            "items":[],"conversation":[],"promptQueue":[]})
    }

    fn read(value: Value, prepared: bool, goal: Option<&str>) -> Result<State> {
        let tab = Existing {
            workspace: "w".into(),
            project: "p".into(),
            pane: "pane".into(),
            worktree: None,
        };
        serde_json::from_value::<Snapshot>(value)?.classify(&tab, "server", "chat", prepared, goal)
    }

    #[test]
    fn unread_deferred_tab_requires_empty_history_and_no_outstanding_actions() {
        let mut value = snapshot();
        let session = &mut value["session"];
        session["unreadCount"] = json!(1);
        session["sidebarState"] = json!("unread");
        session["latestAttentionSequence"] = json!(0);
        session["lastSeenAttentionSequence"] = json!(0);
        assert_eq!(read(value.clone(), false, None).unwrap(), State::Available);
        for key in ["promptQueue", "items", "conversation"] {
            let mut with_message = value.clone();
            with_message[key] = json!([{}]);
            assert_eq!(read(with_message, false, None).unwrap(), State::Started);
        }
        for key in ["pendingQuestion", "pendingPlanApproval"] {
            let mut with_action = value.clone();
            with_action[key] = json!(true);
            assert_eq!(read(with_action, false, None).unwrap(), State::Started);
        }
        value["session"]["agentSessionId"] = json!("other");
        assert_eq!(read(value, false, None).unwrap(), State::Started);
    }

    #[test]
    fn a_queued_prompt_or_either_history_beats_the_deferred_agent_marker() {
        assert_eq!(read(snapshot(), false, None).unwrap(), State::Available);
        for key in ["promptQueue", "items", "conversation"] {
            let mut value = snapshot();
            value[key] = json!([{}]);
            assert_eq!(read(value, false, None).unwrap(), State::Started);
        }
        let mut value = snapshot();
        value.as_object_mut().unwrap().remove("items");
        assert!(read(value, false, None).is_err());
    }

    #[test]
    fn only_prepared_retries_can_continue_after_setting_the_mode_started_the_agent() {
        let mut value = snapshot();
        value["session"]["agentSessionId"] = json!("real");
        assert_eq!(read(value.clone(), false, None).unwrap(), State::Started);
        assert_eq!(read(value.clone(), true, None).unwrap(), State::Available);
        value["session"]["latestAttentionSequence"] = json!(1);
        assert_eq!(read(value, true, None).unwrap(), State::Started);
    }

    #[test]
    fn committed_goals_require_a_matching_attempt_and_destination() {
        let mut value = snapshot();
        value["goal"] = json!({"objective":"Done"});
        assert_eq!(
            read(value.clone(), false, Some("Done")).unwrap(),
            State::Started
        );
        assert_eq!(
            read(value.clone(), true, Some("Other")).unwrap(),
            State::Started
        );
        assert_eq!(
            read(value.clone(), true, Some("Done")).unwrap(),
            State::Received
        );
        for key in ["serverId", "id", "workspaceId", "projectId"] {
            let mut changed = value.clone();
            changed["session"][key] = json!("elsewhere");
            assert!(read(changed, true, Some("Done")).is_err());
        }
    }
}
