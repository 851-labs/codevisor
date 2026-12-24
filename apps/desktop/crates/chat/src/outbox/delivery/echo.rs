use super::{Attempt, Confirmation, Deliveries, Detail, Placement, same_message_id};

impl Deliveries {
    pub(in crate::outbox) fn reconcile_echoes(&mut self, detail: &Detail) {
        self.pending
            .retain(|entry| !detail.echoed(&entry.id, entry.attribution.as_ref()));
        self.sending
            .retain(|entry| !detail.echoed(&entry.prompt.message_id, None));
    }

    pub(in crate::outbox) fn confirm_chat(&mut self, delivered: impl Fn(&str) -> bool) -> bool {
        if self.runner {
            return false;
        }
        let before = self.sending.len() + self.pending.len();
        self.sending
            .retain(|entry| entry.delivery().is_bot() || !delivered(&entry.prompt.message_id));
        self.pending
            .retain(|entry| entry.attribution.is_some() || !delivered(&entry.id));
        self.sending.len() + self.pending.len() != before
    }

    pub(in crate::outbox) fn awaiting_echo(&self, id: &str) -> bool {
        !self.runner
            && (self.sending.iter().any(|e| {
                e.delivery().is_bot()
                    && matches!(e.state, Attempt::Accepted)
                    && same_message_id(&e.prompt.message_id, id, false)
            }) || self.pending.iter().any(|item| {
                item.attribution.is_none()
                    && matches!(item.state, Confirmation::Accepted(_))
                    && same_message_id(&item.id, id, false)
            }))
    }

    pub(in crate::outbox) fn settle_queued(&mut self, id: &str, detail: &Detail) -> bool {
        if self.runner || detail.runner {
            return false;
        }
        let before = self.pending.len();
        self.pending.retain(|item| {
            item.attribution.is_some()
                || item.state != Confirmation::Accepted(Placement::Queued)
                || !same_message_id(&item.id, id, false)
                || !detail.queue().any(|q| item.matches(q, false))
        });
        self.pending.len() != before
    }
}
