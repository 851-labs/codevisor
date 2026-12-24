mod echo;

use crate::{
    action::{Delivery, Placement, Prompt, Receipt},
    attachments::Chip,
    session::{Attachment, Detail, Queued, same_message_id},
};
use desktop_transcript::AppAttribution;
use gpui::Entity;
use std::{
    collections::VecDeque,
    time::{Instant, SystemTime},
};

#[derive(Default)]
pub(crate) struct Deliveries {
    runner: bool,
    next_order: u64,
    sending: VecDeque<Outgoing>,
    pending: Vec<Pending>,
}

pub(super) struct Outgoing {
    pub prompt: Prompt,
    order: u64,
    attempted_at: Instant,
    submitted_at: Option<SystemTime>,
    pub retrying: bool,
    pub files: Vec<Entity<Chip>>,
    pub state: Attempt,
}

pub(super) enum Attempt {
    Waiting,
    Sending(Instant),
    Checking(Instant),
    Accepted,
    Failed(String),
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum QueueSnapshot {
    Ordinary,
    Visible,
}

struct Pending {
    id: String,
    order: u64,
    text: String,
    attachments: Vec<Attachment>,
    attribution: Option<AppAttribution>,
    state: Confirmation,
}

#[derive(PartialEq, Eq)]
enum Confirmation {
    AwaitingReceipt,
    Accepted(Placement),
    WaitingOnTool,
    Absorbed,
}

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
    pub(super) fn new(runner: bool) -> Self {
        Self {
            runner,
            ..Self::default()
        }
    }

    pub(super) fn undelivered(&self) -> impl Iterator<Item = &Outgoing> {
        self.sending
            .iter()
            .filter(|item| !matches!(item.state, Attempt::Accepted))
    }

    pub(super) fn needs_retention(&self) -> bool {
        !self.pending.is_empty() || self.undelivered().next().is_some()
    }

    pub(super) fn forget_confirmations(&mut self) {
        self.pending.clear();
    }

    pub fn is_empty(&self) -> bool {
        self.sending.is_empty() && self.pending.is_empty()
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

    pub(super) fn waiting_on_tool(&self, id: &str) -> Option<&str> {
        self.pending
            .iter()
            .find(|item| {
                same_message_id(&item.id, id, self.runner)
                    && item.state == Confirmation::WaitingOnTool
            })
            .map(|item| item.id.as_str())
    }

    pub fn shows_in_transcript(&self, item: &Queued) -> bool {
        self.pending
            .iter()
            .any(|entry| entry.matches(item, self.runner) && entry.delivery() == Delivery::Steer)
    }

    pub(super) fn push(&mut self, prompt: Prompt, files: Vec<Entity<Chip>>) {
        self.insert(prompt, files, None);
    }

    pub(super) fn insert(
        &mut self,
        prompt: Prompt,
        files: Vec<Entity<Chip>>,
        restored: Option<String>,
    ) {
        if self.sending.iter().any(|entry| {
            same_message_id(&entry.prompt.message_id, &prompt.message_id, self.runner)
                || (!self.runner && entry.prompt.client_action_id == prompt.client_action_id)
        }) || self.pending.iter().any(|entry| {
            entry.attribution.is_none()
                && same_message_id(&entry.id, &prompt.message_id, self.runner)
        }) {
            return;
        }
        self.sending.push_back(Outgoing {
            submitted_at: (restored.is_none() && prompt.delivery.is_bot()).then(SystemTime::now),
            retrying: restored.is_some(),
            prompt,
            order: self.next_order,
            attempted_at: Instant::now(),
            files,
            state: restored.map_or(Attempt::Waiting, Attempt::Failed),
        });
        self.next_order += 1;
    }

    pub(super) fn ready(&mut self) -> Option<&mut Outgoing> {
        if self.active_agent_send().is_some() {
            return None;
        }
        for entry in &mut self.sending {
            match entry.state {
                Attempt::Waiting => return Some(entry),
                Attempt::Checking(_) if !entry.delivery().is_bot() => return None,
                _ => {}
            }
        }
        None
    }

    fn active_agent_send(&self) -> Option<&Outgoing> {
        self.sending
            .iter()
            .find(|entry| !entry.delivery().is_bot() && matches!(entry.state, Attempt::Sending(_)))
    }

    pub(super) fn finish(&mut self, id: &str, result: Result<Receipt, String>) {
        if let Some(pending) = self
            .pending
            .iter_mut()
            .find(|item| item.id == id && item.state == Confirmation::AwaitingReceipt)
        {
            let placement = result.as_ref().map_or(Placement::Queued, |receipt| {
                receipt.placement(Delivery::Steer)
            });
            pending.state = Confirmation::Accepted(placement);
            return;
        }
        let Some(entry) = self
            .request(id)
            .filter(|e| matches!(e.state, Attempt::Sending(_)))
        else {
            return;
        };
        match result {
            Err(error) => entry.state = Attempt::Failed(error),
            Ok(_) if entry.prompt.delivery.is_bot() => {
                entry.state = Attempt::Accepted;
                entry.files.clear();
            }
            Ok(receipt) => {
                let placement = receipt.placement(entry.prompt.delivery);
                self.accept(id, Confirmation::Accepted(placement));
            }
        }
    }

    pub(super) fn retry(&mut self, id: &str) -> Option<&mut Outgoing> {
        let runner = self.runner;
        let entry = self
            .request(id)
            .filter(|e| matches!(e.state, Attempt::Failed(_)) && e.message().can_retry(runner))?;
        entry.retrying = true;
        entry.attempted_at = Instant::now();
        entry.state = Attempt::Checking(entry.attempted_at);
        Some(entry)
    }

    pub(super) fn archived(&mut self) {
        for entry in &mut self.sending {
            if matches!(entry.state, Attempt::Waiting | Attempt::Checking(_)) {
                entry.state = Attempt::Failed("The bot was archived before delivery.".into());
            }
        }
    }

    pub(super) fn confirm_bot(&mut self, delivered: impl Fn(&str) -> bool) -> bool {
        let count = self.sending.len();
        self.sending.retain(|entry| {
            !entry.prompt.delivery.is_bot() || !delivered(&entry.prompt.message_id)
        });
        count != self.sending.len()
    }

    pub(super) fn checked(
        &mut self,
        id: &str,
        cursor: Option<u64>,
        result: Result<&Detail, String>,
    ) {
        let Some(entry) = self
            .request(id)
            .filter(|e| matches!(e.state, Attempt::Checking(_)))
        else {
            return;
        };
        match result {
            Err(error) => entry.state = Attempt::Failed(error),
            Ok(detail)
                if detail.echoed(id, None)
                    || ((detail.runner || entry.delivery().is_bot()) && detail.received(id)) =>
            {
                self.remove_request(id);
            }
            Ok(detail) if detail.received(id) => {
                if let Some(item) = detail
                    .steers()
                    .find(|q| q.matches_message(id, None, detail.runner))
                {
                    self.remember(item);
                    self.remove_request(id);
                } else {
                    self.accept(id, Confirmation::Accepted(Placement::Queued));
                }
            }
            Ok(detail) if cursor.is_some_and(|c| detail.event_cursor < c) => {
                entry.state = Attempt::Failed("Couldn’t verify delivery. Try again.".into());
            }
            Ok(_) => entry.state = Attempt::Waiting,
        }
    }

    pub(super) fn request(&mut self, id: &str) -> Option<&mut Outgoing> {
        self.sending
            .iter_mut()
            .find(|entry| entry.prompt.message_id == id)
    }

    fn remove_request(&mut self, id: &str) -> Option<Outgoing> {
        let index = self
            .sending
            .iter()
            .position(|entry| entry.prompt.message_id == id)?;
        self.sending.remove(index)
    }

    fn accept(&mut self, id: &str, state: Confirmation) {
        if let Some(entry) = self.remove_request(id) {
            self.insert_pending(Pending::from_outgoing(entry, state));
        }
    }

    fn insert_pending(&mut self, item: Pending) {
        let index = self.pending.partition_point(|p| p.order <= item.order);
        self.pending.insert(index, item);
    }

    pub(super) fn cancel_waiting(&mut self, id: &str) {
        self.sending.retain(|entry| {
            entry.prompt.message_id != id || !matches!(entry.state, Attempt::Waiting)
        });
    }

    pub(super) fn discard(&mut self, id: &str) {
        self.sending.retain(|entry| {
            entry.prompt.message_id != id || !matches!(entry.state, Attempt::Failed(_))
        });
    }

    pub(super) fn withdraw(&mut self, id: &str) {
        self.pending.retain(|entry| {
            !same_message_id(&entry.id, id, self.runner)
                || !matches!(
                    entry.state,
                    Confirmation::WaitingOnTool | Confirmation::Absorbed
                )
        });
    }

    pub(super) fn reconcile(&mut self, detail: &Detail, snapshot: QueueSnapshot) {
        self.pending
            .retain_mut(|item| item.still_pending(detail, snapshot));
        if !detail.runner {
            self.observe_queued_send(detail);
            let mut steers: Vec<_> = detail.steers().collect();
            steers.sort_by(|a, b| a.created_at.cmp(&b.created_at));
            for steer in steers {
                self.remember(steer);
            }
        }
        self.sending
            .retain(|e| !detail.received(&e.prompt.message_id));
    }

    fn observe_queued_send(&mut self, detail: &Detail) {
        if let Some(entry) = self.active_agent_send()
            && entry.prompt.delivery == Delivery::Steer
            && detail
                .queue()
                .any(|q| q.matches_message(&entry.prompt.message_id, None, self.runner))
        {
            let id = entry.prompt.message_id.clone();
            self.accept(&id, Confirmation::AwaitingReceipt);
        }
    }

    fn remember(&mut self, steer: &Queued) {
        if let Some(pending) = self
            .pending
            .iter_mut()
            .find(|item| item.matches(steer, self.runner))
        {
            pending.id.clone_from(&steer.id);
            pending.state = Confirmation::WaitingOnTool;
            return;
        }
        let local = self
            .sending
            .iter()
            .find(|entry| steer.matches_message(&entry.prompt.message_id, None, self.runner));
        let mut pending = Pending {
            id: steer.id.clone(),
            order: self.pending.last().map_or(0, |item| item.order),
            text: steer.text.clone(),
            attachments: steer.attachments.clone(),
            attribution: steer.attribution.clone(),
            state: Confirmation::WaitingOnTool,
        };
        if let Some(entry) = local {
            pending.order = entry.order;
            pending.text.clone_from(&entry.prompt.text);
            pending.attachments.clone_from(&entry.prompt.attachments);
        }
        self.insert_pending(pending);
    }
}

impl Pending {
    fn from_outgoing(entry: Outgoing, state: Confirmation) -> Self {
        Self {
            id: entry.prompt.message_id,
            order: entry.order,
            text: entry.prompt.text,
            attachments: entry.prompt.attachments,
            attribution: None,
            state,
        }
    }

    fn matches(&self, item: &Queued, runner: bool) -> bool {
        item.matches_message(&self.id, self.attribution.as_ref(), runner)
    }

    fn still_pending(&mut self, detail: &Detail, snapshot: QueueSnapshot) -> bool {
        if detail.echoed(&self.id, self.attribution.as_ref()) {
            return false;
        }
        if detail.runner {
            return self.state != Confirmation::Accepted(Placement::Queued)
                && !detail.queue().any(|item| self.matches(item, true));
        }
        if matches!(
            self.state,
            Confirmation::AwaitingReceipt | Confirmation::Accepted(Placement::Sent)
        ) || (self.state == Confirmation::Accepted(Placement::Steered)
            && snapshot == QueueSnapshot::Ordinary)
        {
            return true;
        }
        if detail.queue().any(|q| self.matches(q, false)) {
            return false;
        }
        if snapshot == QueueSnapshot::Visible && self.state == Confirmation::WaitingOnTool {
            self.state = Confirmation::Absorbed;
        }
        true
    }

    fn delivery(&self) -> Delivery {
        match self.state {
            Confirmation::Accepted(Placement::Queued) => Delivery::Queue,
            _ => Delivery::Steer,
        }
    }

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
    pub(super) fn delivery(&self) -> Delivery {
        self.prompt.delivery
    }

    pub(super) fn start(&mut self, attachments: Vec<Attachment>) -> Prompt {
        if !attachments.is_empty() {
            self.prompt.attachments = attachments;
        }
        self.state = Attempt::Sending(Instant::now());
        self.prompt.clone()
    }

    fn message(&self) -> Message<'_> {
        let notice = match &self.state {
            Attempt::Waiting => Notice::Waiting,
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
