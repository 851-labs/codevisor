use super::{Api, Event, Page, Session, Update};
use crate::bot_history;
use anyhow::Result;
use serde::Deserialize;
use serde_json::Value;

impl Session {
    pub(super) fn load_failure(&self, error: anyhow::Error) -> Update {
        if (self.capture || self.chat_connection.is_some() || self.bot.is_some())
            && let Some(scope) = crate::cache::revocation(&error)
        {
            return Update::ForgetSnapshot(scope);
        }
        if error.is::<reqwest::Error>() {
            return Update::Connection(Some("Reconnecting to conversation…".to_owned()));
        }
        Update::Connection(Some(format!("Couldn’t load conversation · {error}")))
    }

    pub(super) async fn latest(&mut self, api: &Api) -> Result<Page> {
        let Some(log) = &mut self.bot else {
            let page = api.page(None).await?;
            if self.chat_connection.is_some() {
                super::live::Live::validate(self, &page)?;
            }
            return Ok(page);
        };
        let page = api.conversation_context(None).await?;
        log.newest(&api.session, api.conversation(None).await?)?;
        if page.event_cursor < self.cursor {
            self.cursor = page.event_cursor;
            self.history = Default::default();
        }
        Ok(page)
    }

    pub(super) fn install(&mut self, page: Page) {
        if self.capture {
            self.preview = Some(match &self.bot {
                Some(log) => crate::cache::Snapshot::conversation(log, page.event_cursor),
                None => crate::cache::Snapshot::capture(&page),
            });
        }
        self.cursor = self.cursor.max(page.event_cursor);
        if let Some(mirror) = &mut self.mirror {
            mirror.snapshot();
        }
        self.history.snapshot(page);
        self.snapshot = false;
        self.changed = true;
    }

    pub(super) async fn apply_server(&mut self, api: &Api, mut event: Event) -> Result<()> {
        if self.bot.is_none() && event.payload["sessionUpdate"] == "agent_message_patch" {
            let missing = self.missing_prefix(&event.payload);
            api.complete_patch(&mut event.payload, missing).await?;
        }
        self.apply(event)
    }

    pub(super) fn missing_prefix(&self, payload: &Value) -> bool {
        self.mirror.is_some()
            && payload["parentToolCallId"].is_string()
            && payload["offset"].as_u64().is_some_and(|n| n > 0)
            && self
                .history
                .turns
                .iter()
                .rev()
                .find(|turn| payload["chatItemId"] == turn.item.id.as_str())
                .is_some_and(|turn| !turn.has_prefix(payload))
    }

    pub(super) fn apply_conversation(&mut self, event: &Event) -> Result<bool> {
        let Some(log) = &mut self.bot else {
            return Ok(false);
        };
        let payload = &event.payload;
        if event.kind == "bot.message" {
            let message = bot_history::Message::deserialize(&payload["message"])?;
            if log.posted(&event.subject_id, message)? {
                self.changed = true;
                if self.capture {
                    self.preview = Some(crate::cache::Snapshot::conversation(log, event.id));
                }
            }
            self.refresh = true;
            return Ok(true);
        }
        match payload["sessionUpdate"].as_str() {
            Some("agent_message_patch" | "agent_message_chunk" | "agent_thought_chunk") => {
                if !payload["parentToolCallId"].is_string() {
                    let writing = payload["sessionUpdate"] != "agent_thought_chunk"
                        && payload["phase"] != "commentary";
                    self.changed |= log.writing != writing;
                    log.writing = writing;
                }
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    pub(super) fn history_update(&mut self) -> Update {
        if let Some(log) = &self.bot {
            return Update::Conversation(
                self.history.clone(),
                Box::new(log.clone()),
                self.preview.take(),
            );
        }
        for turn in &self.history.turns {
            if turn.item.role == "assistant" {
                turn.segments();
            }
        }
        match self.preview.take() {
            Some(snapshot) => Update::Latest(self.history.clone(), snapshot),
            None => Update::History(self.history.clone()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        cache::Revocation,
        feed::{Loaded, Request},
        tests::{assistant, page},
    };
    use desktop_core::ServerError;
    use reqwest::StatusCode;
    use serde_json::json;

    fn answer(id: &str, position: u64, text: &str) -> Value {
        let mut item = assistant(id, position);
        item["sessionId"] = "chat".into();
        item["text"] = text.into();
        item["isGenerating"] = false.into();
        item
    }

    #[test]
    fn only_a_latest_page_produces_a_preview_and_it_never_includes_paged_in_history() {
        let mut session = Session {
            capture: true,
            ..Session::default()
        };
        let mut turn = answer("turn", 2, "[answer](file:///private)");
        turn["hasDetails"] = true.into();
        turn["attachments"] = json!([{"fileId":"file","name":"photo","mimeType":"image/png"}]);
        session.install(page(vec![turn.clone()], 8, Some("before")));
        let Update::Latest(history, snapshot) = session.history_update() else {
            panic!()
        };
        assert_eq!(&*snapshot.messages[0].text, "answer");
        assert_eq!(history.before.as_deref(), Some("before"));
        assert_eq!(history.turns[0].earlier.as_deref(), Some("latest"));
        assert_eq!(history.turns[0].item.attachments[0].file_id, "file");
        assert_eq!(
            history.turns[0].response().unwrap().1.text,
            "[answer](file:///private)"
        );

        let earlier = page(vec![answer("first", 1, "older")], 20, None);
        session
            .finish(&Request::Older("before".into()), Ok(Loaded::Older(earlier)))
            .unwrap();
        assert!(matches!(session.history_update(), Update::History(_)));
        session.install(page(vec![turn, answer("end", 3, "new")], 9, Some("before")));
        let Update::Latest(history, snapshot) = session.history_update() else {
            panic!()
        };
        assert_eq!(session.cursor, 9);
        assert_eq!(history.turns.len(), 3);
        let visible: Vec<&str> = snapshot.messages.iter().map(|m| &*m.text).collect();
        assert_eq!(visible, ["answer", "new"]);
    }

    #[test]
    fn transient_failures_keep_the_preview_but_wrong_chats_and_denied_access_revoke_it() {
        let session = Session {
            capture: true,
            ..Session::default()
        };
        let http = |status| {
            ServerError {
                status,
                message: "private detail".into(),
            }
            .into()
        };
        assert!(matches!(
            session.load_failure(http(StatusCode::SERVICE_UNAVAILABLE)),
            Update::Connection(Some(_))
        ));
        assert!(matches!(
            session.load_failure(http(StatusCode::UNAUTHORIZED)),
            Update::ForgetSnapshot(Revocation::Connection)
        ));
        for status in [
            StatusCode::FORBIDDEN,
            StatusCode::NOT_FOUND,
            StatusCode::GONE,
        ] {
            assert!(matches!(
                session.load_failure(http(status)),
                Update::ForgetSnapshot(Revocation::Chat)
            ));
        }
        let wrong = page(vec![answer("turn", 1, "private")], 4, None);
        let mismatch = wrong.validate_session("another").unwrap_err();
        assert!(matches!(
            session.load_failure(mismatch),
            Update::ForgetSnapshot(Revocation::Chat)
        ));
    }
}
