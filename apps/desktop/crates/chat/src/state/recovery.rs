use crate::{BotState, ChatPane};
use desktop_core::ServerError;
use gpui::{Context, Task};
use std::time::Duration;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Read {
    Detail,
    Models,
}

#[derive(Default)]
pub(crate) struct Recovery {
    attempt: u8,
    inspections: u8,
    timer: Option<Task<()>>,
}

fn transient(error: &anyhow::Error) -> bool {
    if desktop_core::sync::is_identity_mismatch(error) {
        return false;
    }
    for cause in error.chain() {
        if let Some(server) = cause.downcast_ref::<ServerError>() {
            return matches!(server.status.as_u16(), 408 | 502 | 503 | 504);
        }
        if let Some(http) = cause.downcast_ref::<reqwest::Error>() {
            return http.status().is_none()
                && (http.is_connect() || http.is_timeout() || http.is_request() || http.is_body());
        }
        if let Some(io) = cause.downcast_ref::<std::io::Error>() {
            use std::io::ErrorKind::*;
            return matches!(
                io.kind(),
                ConnectionReset
                    | ConnectionAborted
                    | ConnectionRefused
                    | TimedOut
                    | NotConnected
                    | BrokenPipe
                    | UnexpectedEof
            );
        }
    }
    false
}

impl Recovery {
    pub(super) fn inspection_failed(&mut self) -> Option<Duration> {
        self.timer = None;
        self.attempt = 0;
        self.inspections = self.inspections.saturating_add(1);
        match self.inspections {
            1 => Some(Duration::from_secs(2)),
            2 => Some(Duration::from_secs(10)),
            _ => None,
        }
    }

    fn pending(&self) -> bool {
        self.attempt > 0 || matches!(self.inspections, 1 | 2)
    }

    pub(super) fn start(&mut self) -> bool {
        self.timer = None;
        self.pending()
    }

    pub(super) fn complete(&mut self, error: Option<&anyhow::Error>) -> Option<Duration> {
        self.timer = None;
        if !error.is_some_and(transient) {
            self.attempt = 0;
            self.inspections = 0;
            return None;
        }
        self.attempt = (self.attempt + 1).min(3);
        Some(Duration::from_millis(500 << (self.attempt - 1)))
    }
}

impl ChatPane {
    fn recovery(&mut self, read: Read) -> &mut Recovery {
        match read {
            Read::Detail => &mut self.detail_recovery,
            Read::Models => &mut self.model_recovery,
        }
    }

    fn can_recover(&self, read: Read, cx: &gpui::App) -> bool {
        self.previews.hidden_since.is_none()
            && self.retention.active()
            && self.outbox.read(cx).active()
            && self.bot != BotState::Archived
            && self.outbox.read(cx).bot != BotState::Archived
            && self.session_id == self.api.session
            && self.api.client.verified_server_id().is_some()
            && match read {
                Read::Detail => {
                    self.refresh_task.is_none()
                        && self.load_error.is_some()
                        && !self.api.client.is_runner()
                }
                Read::Models => {
                    self.capabilities.is_none()
                        && self.scope.is_some()
                        && self.capability_error.is_some()
                        && self.load_error.is_none()
                }
            }
    }

    pub(super) fn retry_read(&mut self, read: Read, delay: Duration, cx: &mut Context<Self>) {
        if !self.can_recover(read, cx) {
            return;
        }
        let connection = self.connection_id();
        self.recovery(read).timer = Some(cx.spawn(async move |weak, cx| {
            cx.background_executor().timer(delay).await;
            let _ = weak.update(cx, |this, cx| {
                this.recovery(read).timer = None;
                if this.connection_id() != connection || !this.can_recover(read, cx) {
                    return;
                }
                match read {
                    Read::Detail => this.refresh(cx),
                    Read::Models => this.load_capabilities(cx),
                }
            });
        }));
    }

    pub(crate) fn resume_reads(&mut self, cx: &mut Context<Self>) {
        for read in [Read::Detail, Read::Models] {
            let retry = self.recovery(read);
            if retry.pending() && retry.timer.is_none() {
                self.retry_read(read, Duration::ZERO, cx);
            }
        }
    }

    pub(crate) fn pause_reads(&mut self) {
        self.detail_recovery.timer = None;
        self.model_recovery.timer = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::StatusCode;

    fn error(status: u16) -> anyhow::Error {
        anyhow::Error::new(ServerError {
            status: StatusCode::from_u16(status).unwrap(),
            message: String::new(),
        })
        .context("Could not load chat")
    }

    #[test]
    fn transient_session_reads_back_off_and_a_success_starts_fresh() {
        let mut retry = Recovery::default();
        for (status, millis) in [(503, 500), (502, 1000), (504, 2000), (408, 2000)] {
            assert_eq!(
                retry.complete(Some(&error(status))),
                Some(Duration::from_millis(millis))
            );
        }
        assert!(retry.complete(None).is_none());
        let reset = std::io::Error::from(std::io::ErrorKind::ConnectionReset).into();
        assert_eq!(
            retry.complete(Some(&reset)),
            Some(Duration::from_millis(500))
        );
    }

    #[test]
    fn failed_inspection_retries_are_bounded_and_success_resets_the_budget() {
        let mut retry = Recovery::default();
        for seconds in [2, 10] {
            assert_eq!(
                retry.inspection_failed(),
                Some(Duration::from_secs(seconds))
            );
            assert!(retry.start());
        }
        assert!(retry.inspection_failed().is_none());
        assert!(!retry.start());
        assert!(retry.complete(None).is_none());
        assert_eq!(retry.inspection_failed(), Some(Duration::from_secs(2)));
        assert!(retry.complete(Some(&error(403))).is_none());
        assert!(!retry.start());
    }

    #[test]
    fn explicit_rejections_and_invalid_session_identity_stop_retries() {
        for status in [400, 401, 403, 404, 409, 422, 501] {
            let mut retry = Recovery::default();
            retry.complete(Some(&error(503)));
            assert!(retry.complete(Some(&error(status))).is_none());
            assert_eq!(retry.attempt, 0);
        }
        let mut retry = Recovery::default();
        for message in [
            "Request failed (503)",
            "Session does not belong to this chat.",
        ] {
            assert!(retry.complete(Some(&anyhow::anyhow!(message))).is_none());
        }
    }
}
