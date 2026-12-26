use super::{Attempt, Chip, Confirmation, Deliveries, Delivery, Detail, Entity, Placement, Prompt};

pub(super) struct Turn {
    pub(super) id: String,
    pub(super) echo: Option<(u64, String)>,
}

impl Deliveries {
    fn sending_turn(&self) -> bool {
        self.turn.as_ref().is_some_and(|turn| turn.echo.is_some())
            || self
                .sending
                .iter()
                .any(|item| !item.delivery().is_bot() && !matches!(item.state, Attempt::Failed(_)))
            || self.pending.iter().any(|p| p.attribution.is_none())
    }

    pub(crate) fn draft_delivery(&self, running: bool, steering: bool, queue: bool) -> Delivery {
        Delivery::resolve(running || self.sending_turn(), steering, queue)
    }

    pub(in crate::outbox) fn submit(
        &mut self,
        prompt: Prompt,
        files: Vec<Entity<Chip>>,
        idle_draft: bool,
    ) -> bool {
        let turn =
            (idle_draft && prompt.delivery == Delivery::Steer && !self.sending_turn()).then(|| {
                Turn {
                    id: prompt.message_id.clone(),
                    echo: None,
                }
            });
        if !self.push(prompt, files) {
            return false;
        }
        if turn.is_some() {
            self.turn = turn;
        }
        true
    }

    pub(in crate::outbox) fn turn_prompt(&self) -> Option<(&str, &str)> {
        let turn = self.turn.as_ref()?;
        let text = if let Some((_, text)) = &turn.echo {
            text
        } else if let Some(entry) = self.sending.iter().find(|p| p.prompt.message_id == turn.id) {
            if entry.retrying || !matches!(entry.state, Attempt::Waiting | Attempt::Sending(_)) {
                return None;
            }
            &entry.prompt.text
        } else {
            &self
                .pending
                .iter()
                .find(|p| {
                    p.id == turn.id
                        && p.attribution.is_none()
                        && matches!(
                            p.state,
                            Confirmation::AwaitingReceipt | Confirmation::Accepted(Placement::Sent)
                        )
                })?
                .text
        };
        Some((&turn.id, text))
    }

    pub(super) fn reconcile_turn(&mut self, detail: &Detail) {
        if self.turn.as_ref().is_some_and(|turn| {
            detail.echoed(&turn.id, None)
                || turn
                    .echo
                    .as_ref()
                    .is_some_and(|(seq, _)| detail.next_sequence() > *seq)
        }) {
            self.turn = None;
        }
    }
}
