use super::{Engine, Local, Outbound, Result, TermMode, Update};
use crate::protocol::Input;

impl Engine {
    pub(super) fn ready_to_send(&self) -> bool {
        self.link.connected() && self.restoring.is_none()
    }

    pub(super) async fn paste(&mut self, text: String, confirmed: bool) -> Result<()> {
        let bracketed = self.screen.mode().contains(TermMode::BRACKETED_PASTE);
        if !confirmed && crate::clipboard::needs_confirmation(&text, bracketed) {
            self.update(Update::PasteInterrupted).await;
            return Ok(());
        }
        self.screen.echo.clear();
        self.screen.local(Local::Follow);
        self.dirty = true;
        self.send(Outbound::Input(Input::Paste {
            text,
            confirmed,
            bracketed,
        }))
        .await
    }

    pub(super) async fn resume_input(&mut self) -> Result<()> {
        if self.restoring.is_none() || self.replay.last < self.replay.live.saturating_sub(1) {
            return Ok(());
        }
        self.flush_history().await?;
        let effects = self.screen.finish_sync();
        self.effects(effects).await?;
        self.restoring = None;
        self.update(Update::Status(None)).await;
        if self.session.output_only() {
            return Ok(());
        }
        let bracketed = self.screen.mode().contains(TermMode::BRACKETED_PASTE);
        let attachment = self
            .outbox
            .attach(self.session.has_replay_cursor().then_some(bracketed));
        if attachment.interrupted {
            self.update(Update::PasteInterrupted).await;
        }
        for message in attachment.messages {
            self.link.send(message).await?;
        }
        if self.focused && self.outbox.v2() {
            self.send(Outbound::Focus).await?;
        }
        Ok(())
    }

    pub(super) async fn buffer_history(&mut self, bytes: &[u8]) -> Result<()> {
        const MAX_HISTORY_BYTES: usize = 4 * 1024 * 1024;
        let complete = self.replay.last >= self.replay.live.saturating_sub(1);
        if self.history.len() + bytes.len() > MAX_HISTORY_BYTES {
            self.flush_history().await?;
        }
        if bytes.len() > MAX_HISTORY_BYTES || (complete && self.history.is_empty()) {
            return self.output(bytes, true, false).await;
        }
        self.history.extend_from_slice(bytes);
        if complete {
            self.flush_history().await?;
        }
        Ok(())
    }

    pub(super) async fn flush_history(&mut self) -> Result<()> {
        if self.history.is_empty() {
            return Ok(());
        }
        let history = std::mem::take(&mut self.history);
        self.output(&history, true, false).await
    }

    pub(super) async fn output(&mut self, data: &[u8], replayed: bool, reset: bool) -> Result<()> {
        const CHUNK_BYTES: usize = 64 * 1024;
        let (first, rest) = data.split_at(data.len().min(CHUNK_BYTES));
        let mut effects = self.screen.write(first, replayed, reset);
        for chunk in rest.chunks(CHUNK_BYTES) {
            tokio::task::yield_now().await;
            effects.extend(self.screen.write(chunk, replayed, false));
        }
        self.dirty = true;
        self.effects(effects).await
    }
}
