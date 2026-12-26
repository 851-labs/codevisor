use crate::{BotState, ChatPane};
use desktop_core::ConnectionId;
use desktop_transcript::{QueueUpdate, SessionProgress, TranscriptPane};
use desktop_ui::run;
use gpui::{Context, Entity};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Refresh {
    Force,
    Through(u64),
}

impl Refresh {
    fn merge(self, other: Self) -> Self {
        match (self, other) {
            (Self::Through(a), Self::Through(b)) => Self::Through(a.max(b)),
            _ => Self::Force,
        }
    }

    fn coverage(self, queued: Option<Self>) -> Option<u64> {
        match queued.map_or(self, |q| self.merge(q)) {
            Self::Through(cursor) => Some(cursor),
            Self::Force => None,
        }
    }

    fn follow_up(self, queued: Option<Self>, accepted: Option<u64>) -> Option<Self> {
        let Some(cursor) = accepted else {
            return queued;
        };
        if queued == Some(Self::Force) || matches!(self,Self::Through(needed) if cursor<needed) {
            return Some(Self::Force);
        }
        queued.filter(|q| matches!(q,Self::Through(through) if *through>cursor))
    }
}

impl ChatPane {
    fn live_source(
        &self,
        source: Entity<TranscriptPane>,
        connection: ConnectionId,
        id: &str,
    ) -> bool {
        source == self.transcript
            && connection == self.connection_id()
            && self.session_id == id
            && self.api.session == id
    }

    fn live_server(&self, server: &str) -> bool {
        !server.is_empty()
            && self.api.client.verified_server_id() == Some(server)
            && self.bot == BotState::Ordinary
            && !self.api.client.is_runner()
            && self.load_error.is_none()
            && self
                .detail
                .as_ref()
                .is_some_and(|detail| !detail.runner && detail.session.server_id == server)
    }

    pub(crate) fn session_progress(
        &mut self,
        source: Entity<TranscriptPane>,
        event: &SessionProgress,
        cx: &mut Context<Self>,
    ) {
        if !self.live_source(source, event.connection_id, &event.session_id) {
            return;
        }
        if !self.live_server(&event.server_id) {
            self.refresh(cx);
            return;
        }
        if let Some(detail) = &mut self.detail {
            if detail.event_cursor >= event.cursor {
                return;
            }
            if !event.refresh {
                detail.invalidate_summary();
                return;
            }
        }
        self.request_detail(Refresh::Through(event.cursor), cx);
    }

    pub(crate) fn queue_update(
        &mut self,
        source: Entity<TranscriptPane>,
        event: &QueueUpdate,
        cx: &mut Context<Self>,
    ) {
        if !self.live_source(source, event.connection_id, &event.session_id) {
            return;
        }
        if let Some(detail) = &mut self.detail {
            detail.invalidate_summary();
        }
        if !self.live_server(&event.server_id) || !self.live_queue(event, cx) {
            self.refresh(cx);
        }
    }

    pub(crate) fn refresh(&mut self, cx: &mut Context<Self>) {
        self.request_detail(Refresh::Force, cx);
    }

    fn request_detail(&mut self, requested: Refresh, cx: &mut Context<Self>) {
        if let Some(detail) = &mut self.detail {
            detail.invalidate_summary();
        }
        if self.refresh_task.is_some() {
            self.reload = Some(
                self.reload
                    .map_or(requested, |prior| prior.merge(requested)),
            );
            return;
        }
        let api = self.api.clone();
        let connection = api.client.connection_id();
        let read = self.outbox.read(cx).reads.begin();
        let verify = self.detail_recovery.start();
        self.refresh_task = Some(run(
            cx,
            async move {
                if verify {
                    api.client.verify_connection().await?;
                }
                api.detail(read).await
            },
            move |this, result, cx| {
                if this.connection_id() != connection {
                    return;
                }
                this.refresh_task = None;
                let queued = this.reload.take();
                if read.is_some() {
                    let outbox = this.outbox.read(cx);
                    if !outbox.active() {
                        return;
                    }
                    let cursor = result.as_ref().ok().map(|detail| detail.event_cursor);
                    if !outbox.reads.accepts(read, cursor) {
                        this.refresh(cx);
                        return;
                    }
                }
                let mut accepted = None;
                let delay = this.detail_recovery.complete(result.as_ref().err());
                match result {
                    Ok(detail)
                        if detail.belongs_to(&this.session_id)
                            && this
                                .api
                                .client
                                .verified_server_id()
                                .is_none_or(|server| server == detail.session.server_id)
                            && this.detail.as_ref().is_none_or(|prior| {
                                prior.session.server_id == detail.session.server_id
                            }) =>
                    {
                        this.load_error = None;
                        let runner = detail.runner && read.is_some();
                        let rollback = this
                            .detail
                            .as_ref()
                            .is_some_and(|prior| detail.event_cursor < prior.event_cursor);
                        if runner || !rollback {
                            accepted = Some(detail.event_cursor);
                            let through = requested
                                .coverage(queued)
                                .filter(|_| this.live_server(&detail.session.server_id));
                            this.apply_detail(detail, through, cx);
                            this.resume_reads(cx);
                        }
                    }
                    Ok(_) => this.load_error = Some("Session does not belong to this chat.".into()),
                    Err(err) => this.load_error = Some(err.to_string()),
                }
                if this.api.client.is_runner() && this.load_error.is_some() {
                    this.scope = None;
                }
                if this.load_error.is_some() && queued.is_none() {
                    this.outbox.update(cx, |outbox, cx| outbox.fail_wake(cx));
                }
                if let Some(next) = requested.follow_up(queued, accepted) {
                    this.request_detail(next, cx);
                } else if let Some(delay) = delay {
                    this.retry_read(super::recovery::Read::Detail, delay, cx);
                }
            },
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::Refresh::*;

    #[test]
    fn a_response_covers_all_earlier_invalidations_but_preserves_a_newer_one() {
        let pending = Some(Through(16).merge(Through(17)).merge(Through(15)));
        assert_eq!(Through(14).coverage(pending), Some(17));
        assert_eq!(Through(14).follow_up(pending, Some(17)), None);
        assert_eq!(Through(14).follow_up(pending, Some(19)), None);
        assert_eq!(Through(14).follow_up(pending, Some(16)), Some(Through(17)));
        assert_eq!(Through(14).follow_up(pending, None), Some(Through(17)));
    }

    #[test]
    fn explicit_and_recovery_requests_cannot_be_cancelled_by_socket_progress() {
        let pending = Some(Through(22).merge(Force).merge(Through(23)));
        assert_eq!(Through(21).follow_up(pending, Some(32)), Some(Force));
        assert_eq!(Through(21).coverage(pending), None);
        assert_eq!(Force.coverage(Some(Through(23))), None);
        assert_eq!(Force.follow_up(Some(Through(23)), Some(24)), None);
        assert_eq!(Force.follow_up(Some(Force), Some(24)), Some(Force));
    }

    #[test]
    fn responses_behind_the_original_request_get_one_full_recovery() {
        assert_eq!(Through(45).follow_up(None, Some(42)), Some(Force));
        assert_eq!(Force.follow_up(None, Some(42)), None);
        assert_eq!(Through(45).follow_up(None, None), None);
    }
}
