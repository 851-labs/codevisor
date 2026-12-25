use super::{Attempt, Deliveries, Detail};

const CHANGED: &str = "The chat changed while reconnecting. Review the message before retrying.";
const FAILED: &str =
    "Couldn’t reopen the chat to send this message. Try again when it’s connected.";

use desktop_core::navigation::Session;

pub(super) struct Target {
    messages: Vec<String>,
    session: Session,
}

impl Target {
    fn same_chat(&self, other: &Session) -> bool {
        let session = &self.session;
        session.id == other.id
            && session.server_id == other.server_id
            && session.workspace_id == other.workspace_id
            && session.project_id == other.project_id
            && session.harness_id == other.harness_id
            && session.created_at == other.created_at
    }

    fn matches(&self, current: &Detail) -> bool {
        let expected = &self.session;
        let actual = &current.session;
        actual.id == expected.id
            && Some(&actual.server_id) == expected.server_id.as_ref()
            && actual.workspace_id == expected.workspace_id
            && actual.created_at.as_ref() == Some(&expected.created_at)
            && actual.project_id == expected.project_id
            && actual.harness_id == expected.harness_id
            && actual.is_archived != Some(true)
    }
}

impl Deliveries {
    pub(in crate::outbox) fn begin_wake(
        &mut self,
        message: String,
        session: &Session,
        runner: bool,
    ) -> bool {
        if self
            .resume
            .as_ref()
            .is_some_and(|target| !target.same_chat(session))
            || runner != self.runner
            || session.project_id.is_empty()
            || session.is_archived
            || session.created_at.is_empty()
            || session.server_id.as_ref().is_none_or(String::is_empty)
            || session.workspace_id.as_ref().is_none_or(String::is_empty)
        {
            return false;
        }
        let Some(entry) = self.request(&message) else {
            return false;
        };
        entry.retrying = false;
        entry.state = Attempt::Resuming;
        self.resume
            .get_or_insert_with(|| {
                Box::new(Target {
                    messages: Vec::new(),
                    session: session.clone(),
                })
            })
            .messages
            .push(message);
        true
    }

    pub(in crate::outbox) fn finish_wake(&mut self, detail: Option<&Detail>) -> bool {
        let Some(expected) = self.resume.take() else {
            return false;
        };
        let runner = self.runner;
        let failure = match detail {
            Some(current) if current.runner == runner && expected.matches(current) => None,
            Some(_) => Some(CHANGED),
            None => Some(FAILED),
        };
        let mut changed = false;
        for id in expected.messages {
            if let Some(entry) = self.request(&id)
                && matches!(entry.state, Attempt::Resuming)
            {
                entry.state =
                    failure.map_or(Attempt::Waiting, |reason| Attempt::Failed(reason.into()));
                changed = true;
            }
        }
        changed
    }
}
