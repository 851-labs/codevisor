use super::{Detail, Outbox};
use gpui::Context;

impl Outbox {
    pub(super) fn watch_updates(&mut self, cx: &mut Context<Self>) {
        if self.api.client.is_runner() {
            return;
        }
        let mut updates = self.api.client.update_pauses();
        self.update_task = Some(cx.spawn(async move |weak, cx| {
            while updates.changed().await.is_ok() {
                if weak
                    .update(cx, |outbox, cx| outbox.update_changed(cx))
                    .is_err()
                {
                    break;
                }
            }
        }));
    }

    fn update_changed(&mut self, cx: &mut Context<Self>) {
        if !self.active() {
            return;
        }
        if self.entries.is_empty() {
            cx.notify();
        } else {
            self.drain(cx);
        }
    }

    pub(super) fn install_gate(&mut self, detail: &Detail) {
        self.harness.clone_from(&detail.session.harness_id);
        self.gate = detail
            .update_gate
            .as_ref()
            .map(|gate| gate.harness_name.clone());
    }

    pub(crate) fn updating(&self) -> Option<String> {
        self.gate.clone().or_else(|| {
            self.api
                .client
                .updating(Some(&self.api.session), &self.harness)
        })
    }

    pub(crate) fn cancel_waiting(&mut self, id: &str, cx: &mut Context<Self>) {
        if self.active() && self.paused() {
            self.entries.cancel_waiting(id);
            self.drain(cx);
        }
    }

    pub(crate) fn paused(&self) -> bool {
        self.updating().is_some()
    }
}
