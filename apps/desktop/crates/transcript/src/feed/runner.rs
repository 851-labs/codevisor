use super::{Event, History, Job, Page, Sender, Session, Update};
use anyhow::{Result, ensure};
use futures_util::stream::FuturesUnordered;
use std::sync::Arc;

#[cfg(test)]
mod tests;

pub(super) struct Replay {
    received: u64,
    pending: bool,
}

impl Replay {
    pub(super) async fn start(
        session: &mut Session,
        page: Page,
        jobs: &mut FuturesUnordered<Job>,
        tx: &Sender<Update>,
    ) -> Result<Self> {
        let mut replay = Self::new(page.event_cursor);
        replay.catch_up(session, page, jobs, tx).await?;
        Ok(replay)
    }

    pub(super) async fn catch_up(
        &mut self,
        session: &mut Session,
        page: Page,
        jobs: &mut FuturesUnordered<Job>,
        tx: &Sender<Update>,
    ) -> Result<bool> {
        session.refresh |= page.event_cursor != session.cursor;
        let reset = page.event_cursor < session.cursor;
        if reset {
            jobs.clear();
            self.received = page.event_cursor;
            session.cursor = page.event_cursor;
            session.history = History::default();
            if let Some(mirror) = &mut session.mirror {
                mirror.reset();
            }
        }
        session.install(page);
        self.pending = false;
        if reset && session.mirror.is_none() {
            tx.send(Update::ResetHistory(session.history.clone()))
                .await?;
            session.changed = false;
        }
        Ok(reset)
    }

    fn new(cursor: u64) -> Self {
        Self {
            received: cursor,
            pending: false,
        }
    }

    pub(super) fn apply(&mut self, session: &mut Session, event: Event) -> Result<()> {
        if event.kind == "snapshot_required" || event.kind == "keepalive" {
            session.snapshot = event.kind == "snapshot_required" || event.id != self.received;
            return Ok(());
        }
        if event.id <= self.received {
            return Ok(());
        }
        ensure!(
            event.id - 1 == self.received
                && event.previous_event_id.is_none_or(|id| id == self.received),
            "Missing runner session event"
        );
        self.received = event.id;
        if event.id <= session.cursor {
            return Ok(());
        }
        session.cursor = event.id;
        if event.is_runner_stream() {
            self.stream(session, &event);
            return Ok(());
        }
        session.refresh = true;
        let payload = &event.payload;
        if session.mirror.is_none() {
            session.changed |= session.history.apply_account_event(&event.kind, payload);
        }
        self.pending |= match event.kind.as_str() {
            "session.output" | "session.error" | "session.attention.updated" => true,
            "session.updated" => {
                payload.get("turnState").is_some()
                    || payload.get("stopReason").is_some()
                    || payload.get("backgroundTasks").is_some()
            }
            _ => false,
        };
        Ok(())
    }

    fn stream(&mut self, session: &mut Session, event: &Event) {
        if self.pending {
            return;
        }
        if session.mirror.is_none()
            && event.payload["sessionUpdate"] == "agent_message_chunk"
            && let Some(turn) = session.history.turns.last_mut()
            && Arc::make_mut(turn).append_runner_text(event.id, &event.payload)
        {
            session.changed = true;
        } else {
            self.pending = true;
        }
    }

    pub(super) fn pending(&self) -> bool {
        self.pending
    }
}

impl Event {
    fn is_runner_stream(&self) -> bool {
        self.kind == "session.output"
            && matches!(
                self.payload["sessionUpdate"].as_str(),
                Some(
                    "agent_message_chunk"
                        | "agent_message_patch"
                        | "agent_thought_chunk"
                        | "tool_call"
                        | "tool_call_update"
                )
            )
    }
}
