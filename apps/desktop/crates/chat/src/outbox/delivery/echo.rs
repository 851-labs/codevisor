use super::{Attempt, Confirmation, Deliveries, Detail, Placement, same_message_id};

impl Deliveries {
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
