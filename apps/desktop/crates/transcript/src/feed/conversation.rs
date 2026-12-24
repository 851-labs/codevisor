use super::{Api, Event, Page, Session, Update};
use crate::bot_history;
use anyhow::Result;
use serde::Deserialize;
use serde_json::Value;

impl Session {
    pub(super) async fn latest(&mut self, api: &Api) -> Result<Page> {
        let Some(log) = &mut self.bot else {
            return api.page(None).await;
        };
        let page = api.conversation_context().await?;
        log.newest(&api.session, api.conversation(None).await?)?;
        if page.event_cursor < self.cursor {
            self.cursor = page.event_cursor;
            self.history = Default::default();
        }
        Ok(page)
    }

    pub(super) fn install(&mut self, page: Page) {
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
            self.changed |= log.posted(&event.subject_id, message)?;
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

    pub(super) fn history_update(&self) -> Update {
        if let Some(log) = &self.bot {
            return Update::Conversation(self.history.clone(), Box::new(log.clone()));
        }
        for turn in &self.history.turns {
            if turn.item.role == "assistant" {
                turn.segments();
            }
        }
        Update::History(self.history.clone())
    }
}
