use super::super::TabIndex;
use super::{ActivityIndex, Desk, WorkspaceActivity, key};
use crate::desk::panes::Content;
use desktop_core::navigation::{ActionRequiredKind, Session, TurnFailure};
use gpui::App;
use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::desk::sidebar) enum Status {
    Input,
    Approval,
    SettingUp,
    Working(Option<i64>),
    Waiting,
    Failed,
    Limited,
}

impl Status {
    pub(in crate::desk::sidebar) fn title(self) -> &'static str {
        match self {
            Self::Input => "Needs Input",
            Self::Approval => "Needs Approval",
            Self::SettingUp => "Setting up",
            Self::Working(_) => "Working",
            Self::Waiting => "Waiting",
            Self::Failed => "Failed",
            Self::Limited => "Usage Limit",
        }
    }

    pub(super) fn is_animated(self) -> bool {
        matches!(self, Self::Working(_) | Self::SettingUp)
    }

    pub(super) fn replaces_leading_icon(self, unread: bool) -> bool {
        match self {
            Self::Waiting => !unread,
            _ => !self.is_animated(),
        }
    }
}

type Chats<'a> = HashSet<(&'a str, Cow<'a, str>)>;

#[derive(Default)]
pub(in crate::desk::sidebar) struct StatusIndex<'a> {
    setup: Chats<'a>,
    waiting: Chats<'a>,
}

impl<'a> StatusIndex<'a> {
    pub(in crate::desk::sidebar) fn new(
        indices: &HashMap<&'a str, (&'a Desk, TabIndex<'a>)>,
        cx: &'a App,
    ) -> Self {
        let mut status = Self::default();
        let routes: HashMap<_, _> = indices
            .iter()
            .map(|(&server, (desk, _))| (desk.client.connection_id(), server))
            .collect();
        for (desk, _) in indices.values() {
            for view in desk.views.values() {
                let Content::Chat(id, view) = view else {
                    continue;
                };
                let chat = view.read(cx);
                if let Some(&server) = routes.get(&chat.connection_id())
                    && chat.is_setting_up(cx)
                {
                    status.setup.insert((server, key(id)));
                }
            }
        }
        for (&server, (_, tabs)) in indices {
            status.observe(server, &tabs.activity);
        }
        status
    }

    fn observe(&mut self, server: &'a str, index: &ActivityIndex<'a>) {
        for child in &index.children {
            if index.session(server, &child.id).is_none() {
                continue;
            }
            let (Some(parent), Some(machine)) = (
                child.created_by_agent_id.as_deref(),
                child.created_by_agent_machine_id.as_deref(),
            ) else {
                continue;
            };
            if parent.is_empty()
                || machine.is_empty()
                || (server == machine && child.id.eq_ignore_ascii_case(parent))
            {
                continue;
            }
            if child.sidebar_state == "inProgress" || self.setup.contains(&(server, key(&child.id)))
            {
                self.waiting.insert((machine, key(parent)));
            }
        }
    }

    pub(in crate::desk::sidebar) fn resolve(
        &self,
        activity: WorkspaceActivity<'a>,
    ) -> Option<Status> {
        match activity {
            WorkspaceActivity::Chat(chat) => self.chat(chat),
            WorkspaceActivity::WorkingTerminal => Some(Status::Working(None)),
            WorkspaceActivity::Empty => None,
        }
    }

    fn chat(&self, chat: &Session) -> Option<Status> {
        if chat.is_archived {
            return None;
        }
        if chat.pending_plan_approval {
            return Some(Status::Approval);
        }
        if chat.action_required {
            return Some(match chat.action_required_kind {
                Some(ActionRequiredKind::Approval | ActionRequiredKind::PlanApproval) => {
                    Status::Approval
                }
                _ => Status::Input,
            });
        }
        let present = |set: &Chats| {
            !set.is_empty()
                && chat
                    .server_id
                    .as_deref()
                    .is_some_and(|server| set.contains(&(server, key(&chat.id))))
        };
        if !chat.sandbox_suspended {
            if present(&self.setup) {
                return Some(Status::SettingUp);
            }
            if chat.sidebar_state == "inProgress" {
                return Some(Status::Working(chat.working_since_ms()));
            }
        }
        if present(&self.waiting) {
            return Some(Status::Waiting);
        }
        match chat.last_turn_failure {
            Some(TurnFailure::UsageLimit) => Some(Status::Limited),
            Some(TurnFailure::Error) => Some(Status::Failed),
            Some(TurnFailure::Unknown) | None => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::chat;
    use super::{
        ActionRequiredKind, ActivityIndex, Status, StatusIndex, TurnFailure, WorkspaceActivity, key,
    };
    use desktop_core::navigation::{Navigation, Session};

    fn child() -> Session {
        let mut child = chat("child", "remote", "other", "inProgress");
        child.created_by_agent_id = Some("PARENT".into());
        child.created_by_agent_machine_id = Some("host".into());
        child
    }

    fn parent_status(children: Vec<Session>, owner: &str, setup: bool) -> Option<Status> {
        let nav = Navigation {
            sessions: children,
            ..Default::default()
        };
        let mut statuses = StatusIndex::default();
        if setup {
            statuses.setup.insert(("remote", key("child")));
        }
        statuses.observe("remote", &ActivityIndex::new(&nav));
        let parent = chat("parent", owner, "abc", "idle");
        statuses.chat(&parent)
    }

    #[test]
    fn waiting_follows_only_the_busy_childs_own_machine_and_parent() {
        assert_eq!(
            parent_status(vec![child()], "host", false),
            Some(Status::Waiting)
        );
        assert_eq!(parent_status(vec![child()], "remote", false), None);
        assert_eq!(parent_status(vec![child()], "third", false), None);
        assert_eq!(parent_status(vec![child(), child()], "host", false), None);
        let mut done = child();
        done.sidebar_state = "idle".into();
        assert_eq!(
            parent_status(vec![done.clone()], "host", true),
            Some(Status::Waiting)
        );
        assert_eq!(parent_status(vec![done.clone()], "host", false), None);
        let mut second = child();
        second.id = "second".into();
        assert_eq!(
            parent_status(vec![done, second], "host", false),
            Some(Status::Waiting)
        );
    }

    #[test]
    fn detached_archived_forked_and_unverified_helpers_do_not_hold_a_parent_open() {
        for row in [
            Session {
                is_detached: true,
                ..child()
            },
            Session {
                is_archived: true,
                ..child()
            },
            Session {
                server_id: Some("spoofed".into()),
                ..child()
            },
            Session {
                sandbox_suspended: true,
                ..child()
            },
            Session {
                created_by_agent_id: None,
                forked_from_agent_id: Some("parent".into()),
                forked_from_agent_machine_id: Some("host".into()),
                ..child()
            },
            Session {
                created_by_agent_machine_id: None,
                ..child()
            },
        ] {
            assert_eq!(parent_status(vec![row], "host", true), None);
        }
    }

    #[test]
    fn requests_override_setup_then_work_then_waiting_and_final_failure() {
        let mut parent = chat("parent", "host", "abc", "inProgress");
        parent.sidebar_state_changed_at = Some("1970-01-01T00:00:00Z".into());
        parent.working_started_at = Some("1970-01-01T01:00:12.005+01:00".into());
        parent.last_turn_failure = Some(TurnFailure::UsageLimit);
        let mut status = StatusIndex::default();
        status.setup.insert(("host", key("PARENT")));
        status.waiting.insert(("host", key("parent")));
        parent.pending_plan_approval = true;
        assert_eq!(status.chat(&parent), Some(Status::Approval));
        parent.pending_plan_approval = false;
        assert_eq!(status.chat(&parent), Some(Status::SettingUp));
        status.setup.clear();
        assert_eq!(status.chat(&parent), Some(Status::Working(Some(12005))));
        parent.sidebar_state = "idle".into();
        assert_eq!(status.chat(&parent), Some(Status::Waiting));
        status.waiting.clear();
        assert_eq!(status.chat(&parent), Some(Status::Limited));
        parent.is_archived = true;
        assert_eq!(status.chat(&parent), None);
    }

    #[test]
    fn sleeping_sandboxes_hide_clocks_and_setup_but_keep_requests_and_failures() {
        let mut row = child();
        row.working_started_at = Some("2026-10-27T12:00:00Z".into());
        row.sandbox_suspended = true;
        let mut statuses = StatusIndex::default();
        statuses.setup.insert(("remote", key("child")));
        assert_eq!(statuses.chat(&row), None);
        assert_eq!(row.working_since_ms(), None);
        row.last_turn_failure = Some(TurnFailure::Error);
        assert_eq!(statuses.chat(&row), Some(Status::Failed));
        row.action_required = true;
        row.action_required_kind = Some(ActionRequiredKind::PlanApproval);
        assert_eq!(statuses.chat(&row), Some(Status::Approval));
        row.action_required_kind = Some(ActionRequiredKind::Unknown);
        assert_eq!(statuses.chat(&row), Some(Status::Input));
    }

    #[test]
    fn absent_or_invalid_dates_never_invent_an_elapsed_value() {
        let mut row = child();
        let statuses = StatusIndex::default();
        assert_eq!(statuses.chat(&row), Some(Status::Working(None)));
        row.working_started_at = Some("running".into());
        assert_eq!(statuses.chat(&row), Some(Status::Working(None)));
        assert_eq!(
            statuses.resolve(WorkspaceActivity::WorkingTerminal),
            Some(Status::Working(None))
        );
        assert_eq!(statuses.resolve(WorkspaceActivity::Empty), None);
    }
}
