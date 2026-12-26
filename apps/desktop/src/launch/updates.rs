use super::{Identity, Launcher};
use desktop_core::{Client, UpdatePause};
use gpui::{Context, Window};
use std::rc::Rc;
use tokio::sync::watch;
use uuid::Uuid;

pub(super) struct Hold {
    id: Uuid,
    machine: String,
    client: Client,
    session: Option<String>,
    harness: String,
}

impl Hold {
    pub(super) fn for_send(
        client: &Client,
        machine: &str,
        ids: &Identity,
        harness: &str,
    ) -> Option<Self> {
        let session = ids.pending_session();
        client.updating(session, harness)?;
        Some(Self {
            id: Uuid::new_v4(),
            machine: machine.to_owned(),
            client: client.clone(),
            session: session.map(str::to_owned),
            harness: harness.to_owned(),
        })
    }

    fn affected(&self, pause: &UpdatePause) -> bool {
        pause
            .subject(self.session.as_deref(), &self.harness)
            .is_some()
    }

    async fn ready(&self, mut changes: watch::Receiver<UpdatePause>) -> bool {
        changes
            .wait_for(|pause| !self.affected(pause))
            .await
            .is_ok()
    }

    fn owns(&self, client: Option<&Client>) -> bool {
        client.is_some_and(|client| client.connection_id() == self.client.connection_id())
    }

    pub(super) fn id(&self) -> Uuid {
        self.id
    }
}

impl Launcher {
    pub(super) fn observe_updates(&mut self, cx: &mut Context<Self>) {
        let client = self
            .waiting
            .as_ref()
            .map_or(&self.client, |hold| &hold.client);
        let id = client.connection_id();
        if self
            .update_observer
            .as_ref()
            .is_some_and(|(old, _)| *old == id)
        {
            return;
        }
        let mut changes = client.update_pauses();
        let task = cx.spawn(async move |weak, cx| {
            while changes.changed().await.is_ok() {
                if weak.update(cx, |_, cx| cx.notify()).is_err() {
                    break;
                }
            }
        });
        self.update_observer = Some((id, task));
    }

    pub(super) fn updating(&self) -> Option<String> {
        if let Some(hold) = &self.waiting {
            return hold.client.updating(hold.session.as_deref(), &hold.harness);
        }
        if self.draft.sandbox.is_some() || !self.routed() {
            return None;
        }
        let harness = self
            .selection
            .model()
            .map(|m| m.harness.as_str())
            .or_else(|| self.draft.preferred.as_ref().map(|(id, _)| id.as_str()))
            .unwrap_or_default();
        self.client
            .updating(self.draft.identity.pending_session(), harness)
    }

    pub(super) fn wait_for_update(
        &mut self,
        hold: Hold,
        window: &Window,
        cx: &mut Context<Self>,
        resume: impl FnOnce(&mut Self, &mut Window, &mut Context<Self>) + 'static,
    ) {
        let hold = Rc::new(hold);
        self.waiting = Some(hold.clone());
        self.sending = Some(cx.spawn_in(window, async move |weak, cx| {
            if !hold.ready(hold.client.update_pauses()).await {
                return;
            }
            let _ = weak.update_in(cx, |this, window, cx| {
                if this
                    .waiting
                    .as_ref()
                    .is_some_and(|current| Rc::ptr_eq(current, &hold))
                {
                    this.stop_sending();
                    resume(this, window, cx);
                    cx.notify();
                }
            });
        }));
        cx.notify();
    }

    pub(super) fn check_wait_route(&mut self, cx: &mut Context<Self>) {
        if let Some(hold) = &self.waiting
            && self.draft.target.pane().is_none()
            && !hold.owns(self.fleet.route(&hold.machine).map(|route| &route.client))
        {
            self.stop_sending();
            self.send_error =
                Some("The machine disconnected. Reconnect to deliver this draft.".into());
            cx.notify();
        }
    }

    pub(super) fn cancel_wait(&mut self, id: Uuid, window: &mut Window, cx: &mut Context<Self>) {
        if self.waiting.as_ref().is_some_and(|hold| hold.id == id) {
            self.stop_sending();
            self.focus(window, cx);
            cx.notify();
        }
    }

    pub(super) fn stop_sending(&mut self) {
        if self.following_active() {
            self.menu = None;
        }
        if let Some(next) = self.following.as_mut() {
            next.cancel_handoff();
        }
        self.sending = None;
        self.checkout = None;
        self.waiting = None;
        if let Some(id) = self.attachments.opening {
            self.attachments.cancel_opening(id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SESSION: &str = "dc476c1c-9a51-40b4-8889-ee29afba0618";

    fn client() -> Client {
        Client::new("https://example.invalid", None).unwrap()
    }

    fn held() -> Hold {
        Hold {
            id: Uuid::new_v4(),
            machine: "verified".into(),
            client: client(),
            session: Some(SESSION.to_owned()),
            harness: "codex".into(),
        }
    }

    #[test]
    fn losing_or_replacing_a_route_does_not_transfer_a_held_send() {
        let hold = held();
        assert!(hold.owns(Some(&hold.client.clone())));
        assert!(!hold.owns(None));
        assert!(!hold.owns(Some(&client())));
    }

    #[tokio::test]
    async fn a_first_message_waits_for_its_chat_even_after_the_machine_is_idle() {
        let pause = |state| serde_json::from_value::<UpdatePause>(state).unwrap();
        let hold = held();
        let (tx, rx) = watch::channel(pause(json!({"state":"drained","remaining":0})));
        let mut ready = std::pin::pin!(hold.ready(rx));
        assert!(futures_util::poll!(&mut ready).is_pending());
        tx.send_replace(pause(
            json!({"state":"idle","remaining":0,"pausedSessionIds":[SESSION]}),
        ));
        assert!(futures_util::poll!(&mut ready).is_pending());
        tx.send_replace(pause(
            json!({"state":"draining","remaining":1,"harnessIds":["pi"]}),
        ));
        assert!(matches!(
            futures_util::poll!(&mut ready),
            std::task::Poll::Ready(true)
        ));
    }

    #[tokio::test]
    async fn the_subscription_observes_an_early_release_but_not_a_dropped_feed() {
        let hold = held();
        let (tx, rx) = watch::channel(
            serde_json::from_value::<UpdatePause>(json!({
                "state":"draining","remaining":1,"harnessIds":["codex"]
            }))
            .unwrap(),
        );
        let pending = hold.ready(rx.clone());
        tx.send_replace(UpdatePause::default());
        assert!(pending.await);
        tx.send_replace(serde_json::from_value(json!({"state":"drained","remaining":0})).unwrap());
        drop(tx);
        assert!(!hold.ready(rx).await);
    }
}
