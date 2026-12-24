use super::{Api, Event, Session, Update};
use crate::bot_history;
use anyhow::Result;
use serde::Deserialize;

impl Session {
    pub(super) async fn reload(&mut self, api: &Api) -> Result<()> {
        let Some(log) = &mut self.bot else {
            self.install(api.page(None).await?);
            return Ok(());
        };
        let page = api.conversation_context().await?;
        log.newest(&api.session, api.conversation(None).await?)?;
        if page.event_cursor < self.cursor {
            self.cursor = page.event_cursor;
            self.history = Default::default();
        }
        self.install(page);
        Ok(())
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
