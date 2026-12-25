use super::*;
use pins::Review;
use roster::Target;
use std::time::Duration;

const REVIEW_AGAIN: Problem =
    Problem::Message("The machine changed. Review its current key before trusting it.");

impl AccountPane {
    pub fn set_direct_paths_allowed(&mut self, allowed: bool, cx: &mut Context<Self>) {
        if self.direct_paths == allowed {
            return;
        }
        self.direct_paths = allowed;
        let Some(session) = &mut self.session else {
            return;
        };
        session.remotes.allow_direct_paths(allowed);
        self.reconcile_remotes(cx);
        cx.notify();
    }

    pub fn machine_access(&self) -> Option<MachineAccess> {
        let session = self.session.as_ref()?;
        session
            .remotes
            .access(&session.roster, session.protected_local_id())
    }

    pub fn registered_key(&self, device: &str) -> Option<&str> {
        let session = self.session.as_ref()?;
        let registration = session.roster.registration(device)?;
        Some(registration.target.public_key())
    }

    pub fn owns_connection(&self, device: &str, connection: desktop_core::ConnectionId) -> bool {
        self.session.as_ref().is_some_and(|session| {
            session
                .remotes
                .owns_connection(&session.roster, device, connection)
        })
    }

    pub fn connection_sandbox(
        &self,
        device: &str,
        connection: desktop_core::ConnectionId,
    ) -> Option<&str> {
        let session = self.session.as_ref()?;
        session
            .remotes
            .connection_sandbox(&session.roster, device, connection)
    }

    pub fn reject_relay_identity(
        &mut self,
        device: &str,
        connection: desktop_core::ConnectionId,
        cx: &mut Context<Self>,
    ) -> bool {
        let rejected = self
            .session
            .as_mut()
            .is_some_and(|session| session.remotes.reject_identity(device, connection));
        if rejected {
            cx.notify();
        }
        rejected
    }

    pub fn forget_machine(&mut self, device: &str, cx: &mut Context<Self>) -> bool {
        let Some(session) = &mut self.session else {
            return false;
        };
        if device.trim().is_empty() || session.protected_local_id() == Some(device) {
            return false;
        }
        let forgotten = session.remotes.forget(device);
        let removed = session
            .roster
            .apply(roster::Change::Remove(device.to_owned()));
        let reviewing = matches!(&self.page, Page::Trust(review) if review.id == device);
        if reviewing {
            self.committing = false;
            self.home();
        }
        if forgotten || removed || reviewing {
            cx.notify();
            return true;
        }
        false
    }

    pub fn can_resume_machine(&self, device: &str) -> bool {
        self.session.as_ref().is_some_and(|session| {
            session
                .remotes
                .can_resume(&session.roster, session.protected_local_id(), device)
        })
    }

    pub fn reconnect_candidates(&self) -> Vec<String> {
        let Some(session) = self.reconnect_session() else {
            return Vec::new();
        };
        session
            .remotes
            .reconnect_candidates(&session.roster, session.protected_local_id())
    }

    pub fn reconnect_machine(&mut self, device_id: &str, cx: &mut Context<Self>) -> bool {
        if self.reconnect_session().is_none() {
            return false;
        }
        let Some(session) = &mut self.session else {
            return false;
        };
        let local = session
            .local_machine
            .as_ref()
            .map(|machine| machine.id.as_str());
        let started = session
            .remotes
            .reconnect(&session.roster, local, device_id, |attempt| {
                Self::start_connection(attempt, cx)
            });
        if started {
            cx.notify();
        }
        started
    }

    fn reconnect_session(&self) -> Option<&Session> {
        let session = self.session.as_ref()?;
        let resolving_local = self.local.is_some() && session.local_machine.is_none();
        let refreshing = session.refresh.is_some() || session.refresh_error.is_some();
        if self.busy() || resolving_local || refreshing || session.hub_error.is_some() {
            return None;
        }
        Some(session)
    }

    pub fn review_machine_key(&mut self, device_id: &str, cx: &mut Context<Self>) -> bool {
        let Some(session) = self.machine_session(device_id) else {
            return false;
        };
        let Some(review) = session.key_review(device_id) else {
            return false;
        };
        self.error = None;
        self.page = Page::Trust(review);
        cx.notify();
        true
    }

    pub fn connect_machine(
        &mut self,
        device_id: &str,
        sandbox_id: Option<&str>,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(session) = self.machine_session(device_id) else {
            return false;
        };
        let Some(machine) = session.roster.registration(device_id) else {
            return false;
        };
        let selection = session.remotes.select(machine, sandbox_id, |attempt| {
            Self::start_connection(attempt, cx)
        });
        match selection {
            None => return false,
            Some(remote::Selection::Open(event)) => cx.emit(event),
            Some(remote::Selection::Started) => {}
        }
        self.error = None;
        cx.notify();
        true
    }

    fn start_connection(attempt: Arc<remote::Attempt>, cx: &mut Context<Self>) -> Task<()> {
        cx.spawn(async move |weak, cx| {
            let work = attempt.clone();
            let result = desktop_core::background(async move { work.connect().await }).await;
            let monitor = weak.update(cx, |pane, cx| {
                let session = pane.session.as_mut()?;
                let event = session.remotes.finish(&attempt, result)?;
                cx.emit(event);
                cx.notify();
                session.remotes.monitor(attempt.device())
            });
            let Ok(Some((connection, mut rejected))) = monitor else {
                return;
            };
            if rejected.wait_for(|rejected| *rejected).await.is_ok() {
                let _ = weak.update(cx, |pane, cx| {
                    if pane.reject_relay_identity(attempt.device(), connection, cx) {
                        cx.emit(AccountEvent::DisconnectRemote(attempt.device().to_owned()));
                    }
                });
            }
        })
    }

    fn machine_session(&mut self, device_id: &str) -> Option<&mut Session> {
        if self.busy() || self.approval.is_some() || !matches!(self.page, Page::Home) {
            return None;
        }
        self.session
            .as_mut()
            .filter(|session| session.protected_local_id() != Some(device_id))
    }

    pub(super) fn select_machine(&mut self, target: &Target, cx: &mut Context<Self>) {
        let id = &target.device_id;
        let current = self
            .session
            .as_ref()
            .and_then(|session| session.roster.get(id));
        if current.is_some_and(|machine| &machine.target == target)
            && !self.review_machine_key(id, cx)
        {
            self.connect_machine(id, None, cx);
        }
    }

    pub(super) fn trust_key(&mut self, review: &Review, cx: &mut Context<Self>) {
        if self.busy() || !matches!(&self.page, Page::Trust(current) if current == review) {
            return;
        }
        let Some(session) = &mut self.session else {
            return;
        };
        if !session.review_current(review) {
            self.page = Page::Home;
            self.error = Some(REVIEW_AGAIN);
            cx.notify();
            return;
        }
        let Ok(pins) = session.remotes.pins.clone() else {
            return;
        };
        let review = review.clone();
        session.refresh = None;
        self.committing = true;
        self.run(
            cx,
            async move { pins.confirm(review).await },
            |pane, result, cx| {
                let Some(session) = &mut pane.session else {
                    return;
                };
                session.refresh = None;
                match result {
                    Ok(pins) => {
                        if let Page::Trust(review) = &pane.page {
                            session.remotes.reviewed(&session.roster, review, pins);
                        }
                        pane.page = Page::Home;
                        pane.reconcile_remotes(cx);
                    }
                    Err(e) => pane.error = Some(e),
                }
                pane.refresh_machines(Duration::ZERO, cx);
            },
        );
    }

    pub(super) fn reconcile_remotes(&mut self, cx: &mut Context<Self>) {
        let Some(session) = &mut self.session else {
            return;
        };
        for event in session.remotes.reconcile(&session.roster) {
            cx.emit(event);
        }
        if let Page::Trust(review) = &self.page
            && !session.review_current(review)
        {
            self.page = Page::Home;
            self.error = Some(REVIEW_AGAIN);
        }
    }

    pub(super) fn close_remotes(&mut self, interrupted: bool, cx: &mut Context<Self>) {
        if let Some(session) = &mut self.session {
            let events = if interrupted {
                session.remotes.interrupt(&session.roster)
            } else {
                session.remotes.close()
            };
            for event in events {
                cx.emit(event);
            }
        }
        if matches!(self.page, Page::Trust(_)) {
            self.page = Page::Home;
        }
    }
}

impl Session {
    fn key_review(&self, device_id: &str) -> Option<Review> {
        self.remotes.review(self.roster.registration(device_id)?)
    }

    fn review_current(&self, review: &Review) -> bool {
        self.key_review(&review.id).as_ref() == Some(review)
    }
}
