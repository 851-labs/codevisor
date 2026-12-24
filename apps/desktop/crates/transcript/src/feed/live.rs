use super::{Api, Event, Page, Sender, Session, Update};
use anyhow::{Result, ensure};
use desktop_core::ConnectionId;
use serde_json::Value;

mod fallback;
pub use fallback::ModelFallback;
mod fields;
#[cfg(test)]
mod tests;

pub struct QueueUpdate {
    pub connection_id: ConnectionId,
    pub session_id: String,
    pub server_id: String,
    pub cursor: u64,
    pub items: Value,
}

pub struct SessionProgress {
    pub connection_id: ConnectionId,
    pub session_id: String,
    pub server_id: String,
    pub cursor: u64,
    pub refresh: bool,
}

pub(super) struct Live {
    connection: ConnectionId,
    server: Option<String>,
    pub received: u64,
}

impl Live {
    pub(super) fn new(connection: ConnectionId, cursor: u64) -> Self {
        Self {
            connection,
            server: None,
            received: cursor,
        }
    }

    fn advance(&mut self, event: &Event) -> Result<bool> {
        if let Some(id) = event.envelope.get("serverId").and_then(Value::as_str) {
            ensure!(
                !id.is_empty() && self.server.as_deref().is_none_or(|known| known == id),
                "Session server changed"
            );
            self.server.get_or_insert_with(|| id.to_owned());
        }
        ensure!(
            event.kind != "snapshot_required",
            "Session snapshot required"
        );
        if event.kind == "keepalive" {
            ensure!(event.id == self.received, "Session cursor changed");
            return Ok(false);
        }
        if event.id <= self.received {
            return Ok(false);
        }
        ensure!(
            event.previous_event_id.unwrap_or(event.id - 1) == self.received,
            "Missing session event"
        );
        self.received = event.id;
        Ok(true)
    }

    fn progress(&self, session: &mut Session, id: &str, refresh: bool) {
        let Some(server) = self.server.as_ref() else {
            session.refresh = true;
            return;
        };
        let progress = session.progress.get_or_insert_with(|| SessionProgress {
            connection_id: self.connection,
            session_id: id.to_owned(),
            server_id: server.clone(),
            cursor: self.received,
            refresh: false,
        });
        progress.cursor = self.received;
        progress.refresh |= refresh;
    }

    pub(super) async fn apply(
        &mut self,
        session: &mut Session,
        api: &Api,
        mut event: Event,
        tx: &Sender<Update>,
    ) -> Result<()> {
        if !self.advance(&event)? {
            return Ok(());
        }
        if let Some(notice) = event.model_fallback(api) {
            tx.send(Update::ModelFallback(Box::new(notice))).await?;
        }
        let ordered = event.ordered();
        if event.kind == "session.queue.updated" {
            if ordered
                && event.visible_queue()
                && let Some(server_id) = self.server.clone()
            {
                let update = QueueUpdate {
                    connection_id: self.connection,
                    session_id: api.session.clone(),
                    server_id,
                    cursor: event.id,
                    items: event.payload["queue"].take(),
                };
                tx.send(Update::Queue(Box::new(update))).await?;
                session.cursor = session.cursor.max(event.id);
                if let Some(progress) = &mut session.progress {
                    progress.cursor = self.received;
                }
                return Ok(());
            }
            session.refresh = true;
        }
        if event.id <= session.cursor {
            if event.kind == "session.authRequired" {
                session.changed |= session
                    .history
                    .apply_account_event(&event.kind, &event.payload);
            }
            if let Some(progress) = &mut session.progress {
                progress.cursor = self.received;
            }
            return Ok(());
        }
        if ordered && event.usage_only() {
            session.cursor = event.id;
            self.progress(session, &api.session, false);
            return Ok(());
        }
        if ordered && event.confirm_start(&mut session.history) {
            session.cursor = event.id;
            session.changed = true;
            self.progress(session, &api.session, true);
            return Ok(());
        }
        let forced = session.refresh;
        session.apply_server(api, event).await?;
        if session.snapshot {
            if !ordered {
                return Ok(());
            }
            Self::reconcile(session, api.page(None).await?)?;
        }
        if ordered && !forced && std::mem::take(&mut session.refresh) {
            self.progress(session, &api.session, true);
        } else if let Some(progress) = &mut session.progress {
            progress.cursor = self.received;
        }
        Ok(())
    }

    pub(super) fn validate(session: &Session, page: &Page) -> Result<()> {
        ensure!(
            page.event_cursor >= session.cursor && !page.has_newer,
            "Session history is behind"
        );
        Ok(())
    }

    fn reconcile(session: &mut Session, page: Page) -> Result<()> {
        Self::validate(session, &page)?;
        session.install(page);
        session.refresh = true;
        Ok(())
    }
}
