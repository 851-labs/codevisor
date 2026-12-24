use crate::{
    api::{Item, Page},
    model::{History, Turn},
};
use serde_json::Value;
use std::sync::Arc;

#[derive(Clone, Default)]
pub(crate) struct Recovery {
    has_newer: bool,
    pub(super) auto_resume: Option<super::AutoResume>,
    authentication: Option<Authentication>,
}

#[derive(Clone)]
struct Authentication {
    owner: Option<String>,
    message: Arc<str>,
}

pub(crate) enum Target {
    SignIn(Arc<Turn>),
    SwitchAccount(Arc<Turn>),
    Banner(Arc<str>),
}

impl Target {
    pub(super) fn same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::SignIn(a), Self::SignIn(b))
            | (Self::SwitchAccount(a), Self::SwitchAccount(b)) => Arc::ptr_eq(a, b),
            (Self::Banner(a), Self::Banner(b)) => Arc::ptr_eq(a, b),
            _ => false,
        }
    }
}

impl History {
    pub(super) fn account_target(&self, session: &str) -> Option<Target> {
        if self.recovery.has_newer || session.trim().is_empty() {
            return None;
        }
        let latest = self.latest_message();
        if latest.is_some_and(|turn| !turn.item.session_id.eq_ignore_ascii_case(session)) {
            return None;
        }
        let auth = self.recovery.authentication.as_ref();
        let banner = || auth.map(|auth| Target::Banner(auth.message.clone()));
        let Some(turn) = latest.filter(|turn| turn.item.stopped_assistant()) else {
            return banner();
        };
        let item = &turn.item;
        match item.stop_kind.as_deref() {
            Some("usageLimit") => (!self
                .recovery
                .auto_resume
                .as_ref()
                .is_some_and(super::AutoResume::resuming))
            .then(|| Target::SwitchAccount(turn.clone())),
            Some("authRequired") => Some(Target::SignIn(turn.clone())),
            _ if self.recovery.matches_error(item.stop_detail.as_deref()) => {
                Some(Target::SignIn(turn.clone()))
            }
            Some("forbidden") => Some(Target::SwitchAccount(turn.clone())),
            _ => banner(),
        }
    }

    fn latest_message(&self) -> Option<&Arc<Turn>> {
        self.turns
            .iter()
            .rfind(|turn| turn.item.is_account_context())
    }

    pub(crate) fn apply_account_event(&mut self, kind: &str, payload: &Value) -> bool {
        match kind {
            "session.authRequired" => self.require_sign_in(payload["detail"].as_str()),
            "session.error" => self.apply_session_error(payload),
            "session.autoResume.updated" => {
                let Some(next) = super::AutoResume::update(payload) else {
                    return false;
                };
                if self.recovery.auto_resume == next {
                    return false;
                }
                self.recovery.auto_resume = next;
                true
            }
            "session.updated" if payload["turnState"] == "started" => {
                self.recovery.authentication.take().is_some()
            }
            "session.output" if payload["role"] == "user" && payload["startsTurn"] == true => {
                self.recovery.authentication.take().is_some()
            }
            _ => false,
        }
    }

    fn apply_session_error(&mut self, payload: &Value) -> bool {
        if let Some(id) = payload["chatItemId"].as_str()
            && self
                .latest_message()
                .is_none_or(|turn| !turn.item.id.eq_ignore_ascii_case(id))
        {
            return false;
        }
        let message = payload["message"].as_str();
        if payload["stopKind"] == "authRequired" {
            return self.require_sign_in(message);
        }
        !self.recovery.matches_error(message) && self.recovery.authentication.take().is_some()
    }

    fn require_sign_in(&mut self, message: Option<&str>) -> bool {
        let message = message
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Sign-in expired. Sign in again in Harness Settings to continue.");
        self.recovery.authentication = Some(Authentication {
            owner: self.latest_message().map(|turn| turn.item.id.clone()),
            message: message.into(),
        });
        true
    }
}

impl Item {
    fn is_account_context(&self) -> bool {
        self.origin.is_none() && !(self.role == "user" && self.sent_by_agent_id.is_some())
    }

    fn stopped_assistant(&self) -> bool {
        self.role == "assistant"
            && !self.is_generating
            && !self.id.trim().is_empty()
            && self.has_stop_notice()
    }

    pub(crate) fn has_stop_notice(&self) -> bool {
        self.stop_kind.as_deref() == Some("usageLimit")
            || self
                .stop_detail
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
    }
}

impl Recovery {
    pub(crate) fn snapshot(&mut self, page: &Page) {
        self.has_newer = page.has_newer;
        self.auto_resume = page.auto_resume.clone();
        if let Some(auth) = &self.authentication {
            let latest = page.items.iter().rfind(|item| item.is_account_context());
            if latest.map(|item| &item.id) != auth.owner.as_ref() {
                self.authentication = None;
            }
        }
    }

    pub(crate) fn matches_error(&self, message: Option<&str>) -> bool {
        self.authentication
            .as_ref()
            .is_some_and(|auth| Some(auth.message.as_ref()) == message)
    }

    pub(crate) fn requires_sign_in(&self) -> bool {
        self.authentication.is_some()
    }
}
