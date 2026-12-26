use super::{Navigation, Pane, Session};
use serde::{Deserialize, Deserializer};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TerminalActivity {
    Working,
    Idle,
    Done,
    Blocked,
    Error,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AgentPaneStatus {
    Working,
    Unread,
    ActionRequired,
    Error,
}

pub(super) fn terminal_activity<'de, D: Deserializer<'de>>(
    decoder: D,
) -> Result<Option<TerminalActivity>, D::Error> {
    let value = Option::<String>::deserialize(decoder)?;
    Ok(match value.as_deref() {
        Some("working") => Some(TerminalActivity::Working),
        Some("idle") => Some(TerminalActivity::Idle),
        Some("done") => Some(TerminalActivity::Done),
        Some("blocked") => Some(TerminalActivity::Blocked),
        Some("error") => Some(TerminalActivity::Error),
        _ => None,
    })
}

impl Pane {
    pub fn terminal_agent_status(&self) -> Option<AgentPaneStatus> {
        if self.provider_id != "codevisor" || self.pane_type != "terminal" {
            return None;
        }
        match self.terminal_activity? {
            TerminalActivity::Working => Some(AgentPaneStatus::Working),
            TerminalActivity::Idle => None,
            TerminalActivity::Done => Some(AgentPaneStatus::Unread),
            TerminalActivity::Blocked => Some(AgentPaneStatus::ActionRequired),
            TerminalActivity::Error => Some(AgentPaneStatus::Error),
        }
    }
}

impl Navigation {
    pub fn set_sandbox_suspended(&mut self, suspended: bool) {
        for session in &mut self.sessions {
            session.sandbox_suspended = suspended;
        }
    }
}

impl Session {
    pub fn display_state(&self) -> &str {
        if !self.sandbox_suspended || self.sidebar_state != "inProgress" {
            return &self.sidebar_state;
        }
        if self.has_unread_error {
            "errored"
        } else if self.action_required || self.pending_plan_approval {
            "waitingForUser"
        } else if self.unread_count > 0 {
            "unread"
        } else {
            "idle"
        }
    }

    pub fn pane_status(&self) -> Option<AgentPaneStatus> {
        if self.has_unread_error {
            return Some(AgentPaneStatus::Error);
        }
        if self.action_required || (self.sandbox_suspended && self.pending_plan_approval) {
            return Some(AgentPaneStatus::ActionRequired);
        }
        if self.display_state() == "inProgress" {
            return Some(AgentPaneStatus::Working);
        }
        (self.unread_count > 0).then_some(AgentPaneStatus::Unread)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn terminal(activity: Option<&str>) -> Value {
        let mut record = json!({
            "id": "pane", "workspaceId": "workspace", "providerId": "codevisor",
            "paneType": "terminal", "title": "Terminal", "revision": 1, "createdAt": ""
        });
        if let Some(value) = activity {
            record["terminalActivity"] = json!(value);
        }
        record
    }

    #[test]
    fn terminal_activity_alone_changes_the_tab_indicator() {
        use AgentPaneStatus as Status;
        use TerminalActivity as Activity;

        let mut nav = Navigation::default();
        let updates = [
            (
                Some("working"),
                Some(Activity::Working),
                Some(Status::Working),
            ),
            (Some("done"), Some(Activity::Done), Some(Status::Unread)),
            (
                Some("blocked"),
                Some(Activity::Blocked),
                Some(Status::ActionRequired),
            ),
            (Some("error"), Some(Activity::Error), Some(Status::Error)),
            (Some("idle"), Some(Activity::Idle), None),
            (Some("thinking"), None, None),
            (None, None, None),
        ];
        for (index, (value, activity, status)) in updates.into_iter().enumerate() {
            let delta = json!({
                "eventCursor": index + 1, "panes": [terminal(value)], "deleted": [],
                "projects": [], "workspaces": [], "sessions": [], "checkouts": []
            });
            nav.apply(serde_json::from_value(delta).unwrap());
            let updated = nav.pane("pane").unwrap();
            assert_eq!(updated.terminal_activity, activity, "{value:?}");
            assert_eq!(updated.terminal_agent_status(), status, "{value:?}");
        }
    }

    #[test]
    fn terminal_activity_cannot_override_a_plugin_or_chat_icon() {
        let mut plugin: Pane = serde_json::from_value(terminal(Some("working"))).unwrap();
        plugin.provider_id = "plugin:example".into();
        assert_eq!(plugin.terminal_agent_status(), None);

        let mut chat: Pane = serde_json::from_value(terminal(Some("done"))).unwrap();
        chat.pane_type = "chat".into();
        assert_eq!(chat.terminal_agent_status(), None);
    }

    #[test]
    fn a_suspended_guest_quiets_only_the_work_indicator_and_never_the_turn() {
        use AgentPaneStatus as Status;
        let mut session: Session = serde_json::from_value(json!({
            "id":"chat","title":"Chat","projectId":"project","harnessId":"assistant",
            "createdAt":"","sidebarState":"inProgress","sandboxSuspended":true
        }))
        .unwrap();
        assert_eq!(session.pane_status(), Some(Status::Working));
        session.sandbox_suspended = true;
        assert_eq!(session.pane_status(), None);
        assert_eq!(session.display_state(), "idle");
        session.unread_count = 1;
        assert_eq!(session.pane_status(), Some(Status::Unread));
        assert_eq!(session.display_state(), "unread");
        session.action_required = true;
        assert_eq!(session.display_state(), "waitingForUser");
        assert_eq!(session.pane_status(), Some(Status::ActionRequired));
        session.has_unread_error = true;
        assert_eq!(session.display_state(), "errored");
        assert_eq!(session.pane_status(), Some(Status::Error));
        assert_eq!(session.sidebar_state, "inProgress");
        session.sandbox_suspended = false;
        assert_eq!(session.display_state(), "inProgress");
    }

    #[test]
    fn chat_tabs_prioritize_unread_errors_then_input_then_work_over_unread_messages() {
        use AgentPaneStatus as Status;

        for (state, error, action, unread, expected) in [
            ("waitingForUser", true, true, 1, Some(Status::Error)),
            (
                "waitingForUser",
                false,
                true,
                1,
                Some(Status::ActionRequired),
            ),
            ("inProgress", false, true, 1, Some(Status::ActionRequired)),
            ("inProgress", false, false, 1, Some(Status::Working)),
            ("unread", false, false, 1, Some(Status::Unread)),
            ("idle", false, false, 1, Some(Status::Unread)),
            ("errored", true, false, 1, Some(Status::Error)),
            ("errored", false, false, 0, None),
            ("idle", false, false, 0, None),
        ] {
            let session: Session = serde_json::from_value(json!({
                "id": "chat", "projectId": "project", "title": "Chat", "createdAt": "",
                "harnessId": "assistant", "sidebarState": state, "hasUnreadError": error,
                "actionRequired": action, "unreadCount": unread
            }))
            .unwrap();
            assert_eq!(session.pane_status(), expected, "{session:?}");
        }
    }
}
