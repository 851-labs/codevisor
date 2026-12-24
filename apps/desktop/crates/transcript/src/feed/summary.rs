use super::{Event, Session, Update};
use crate::{TranscriptEvent, TranscriptPane};
use anyhow::Result;
use async_channel::Sender;
use desktop_core::ConnectionId;
use gpui::Context;
use serde_json::Value;

#[cfg(test)]
mod tests;

pub struct SessionSummaryUpdate {
    pub connection_id: ConnectionId,
    pub cursor: u64,
    pub summary: Value,
}

impl TranscriptPane {
    pub(crate) fn publish_summary(&self, update: SessionSummaryUpdate, cx: &mut Context<Self>) {
        if self.host.is_some()
            && self.connection.is_none()
            && self.ready
            && self.conversation.is_none()
            && !self.client.is_runner()
            && self.client.connection_id() == update.connection_id
            && update.summary["id"].as_str() == Some(self.session_id.as_str())
        {
            cx.emit(update);
        } else {
            cx.emit(TranscriptEvent::RefreshSession);
        }
    }
}

impl Session {
    pub(super) fn request_refresh(&mut self, event: Event) {
        if let Some(connection_id) = self.chat_connection
            && !self.refresh
            && self.summary.is_none()
            && self.progress.is_none()
            && !self.changed
            && !self.snapshot
            && event.is_summary_after(self.cursor)
        {
            self.summary = Some(Box::new(SessionSummaryUpdate {
                connection_id,
                cursor: event.id,
                summary: event.payload,
            }));
        } else {
            self.refresh = true;
        }
    }

    pub(super) async fn publish(&mut self, tx: &Sender<Update>) -> Result<()> {
        let refresh = self.take_refresh();
        if let Some(mirror) = &mut self.mirror {
            if std::mem::take(&mut self.changed)
                && let Some(update) = mirror.update(&self.history)
            {
                tx.send(Update::Subagent(update)).await?;
            }
            return Ok(());
        }
        if std::mem::take(&mut self.changed) {
            tx.send(self.history_update()).await?;
        }
        if let Some(update) = refresh {
            tx.send(update).await?;
        }
        Ok(())
    }

    fn take_refresh(&mut self) -> Option<Update> {
        let summary = self.summary.take();
        let progress = self.progress.take();
        if std::mem::take(&mut self.refresh) {
            return Some(Update::RefreshSession);
        }
        let Some(summary) = summary else {
            return progress.map(Update::Progress);
        };

        if self.changed || self.snapshot || self.cursor != summary.cursor {
            return Some(Update::RefreshSession);
        }
        Some(Update::SessionSummary(summary))
    }
}

impl Event {
    fn is_summary_after(&self, cursor: u64) -> bool {
        let meta = &self.envelope;
        self.kind == "session.updated"
            && self.previous_event_id == Some(cursor)
            && cursor.checked_add(1) == Some(self.id)
            && meta.len() == 4
            && meta.get("subjectRevision").and_then(Value::as_u64) == Some(self.id)
            && meta
                .get("globalEventId")
                .and_then(Value::as_u64)
                .is_some_and(|id| id > 0)
            && meta
                .get("createdAt")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
            && self.payload["serverId"].is_string()
            && meta.get("serverId") == self.payload.get("serverId")
            && self.payload["id"].as_str() == Some(self.subject_id.as_str())
            && self.payload["projectId"].is_string()
            && self.payload["title"].is_string()
            && self.payload.get("sessionUpdate").is_none()
    }
}
