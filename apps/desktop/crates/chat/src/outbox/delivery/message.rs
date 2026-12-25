use super::{Attempt, Confirmation, Deliveries, Outgoing, Pending};
use crate::{action::Delivery, attachments::Chip, session::Attachment};
use desktop_transcript::AppAttribution;
use gpui::Entity;
use std::time::{Instant, SystemTime};

pub(crate) struct Message<'a> {
    pub id: &'a str,
    pub text: &'a str,
    pub attachments: &'a [Attachment],
    pub chips: &'a [Entity<Chip>],
    pub file_count: usize,
    pub sender: Option<&'a str>,
    pub attempted_at: Option<Instant>,
    pub submitted_at: Option<SystemTime>,
    pub delivery: Delivery,
    pub notice: Notice<'a>,
}

impl Message<'_> {
    pub fn can_retry(&self, runner: bool) -> bool {
        !runner || self.file_count == 0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Notice<'a> {
    Waiting,
    Sending(Instant),
    Failed(&'a str),
    Accepted,
    WaitingOnTool,
}

impl Deliveries {
    pub(crate) fn opening_prompt(&self) -> Option<&str> {
        let first = self.messages().find(|m| m.delivery == Delivery::Steer)?;
        (first.sender.is_none() && !matches!(first.notice, Notice::Failed(_))).then_some(first.text)
    }

    pub fn messages(&self) -> impl Iterator<Item = Message<'_>> {
        let mut pending = self.pending.iter().peekable();
        let mut sending = self.sending.iter().peekable();
        std::iter::from_fn(move || {
            if let Some(item) = pending.peek()
                && sending.peek().is_none_or(|entry| item.order <= entry.order)
            {
                return pending.next().map(Pending::message);
            }
            sending.next().map(Outgoing::message)
        })
    }
}

impl Pending {
    fn message(&self) -> Message<'_> {
        Message {
            id: &self.id,
            text: &self.text,
            attachments: &self.attachments,
            chips: &[],
            file_count: self.attachments.len(),
            sender: self.attribution.as_ref().map(AppAttribution::sender),
            attempted_at: None,
            submitted_at: None,
            delivery: self.delivery(),
            notice: if self.state == Confirmation::WaitingOnTool {
                Notice::WaitingOnTool
            } else {
                Notice::Accepted
            },
        }
    }
}

impl Outgoing {
    pub(super) fn message(&self) -> Message<'_> {
        let notice = match &self.state {
            Attempt::Waiting | Attempt::Resuming => Notice::Waiting,
            Attempt::Accepted => Notice::Accepted,
            Attempt::Checking(start) | Attempt::Sending(start) => Notice::Sending(*start),
            Attempt::Failed(error) => Notice::Failed(error),
        };
        Message {
            id: &self.prompt.message_id,
            text: &self.prompt.text,
            attachments: &self.prompt.attachments,
            chips: &self.files,
            file_count: self.files.len().max(self.prompt.attachments.len()),
            sender: None,
            attempted_at: Some(self.attempted_at),
            submitted_at: self.submitted_at,
            delivery: self.prompt.delivery,
            notice,
        }
    }
}
