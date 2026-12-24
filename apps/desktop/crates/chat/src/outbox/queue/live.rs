use super::{BotState, ChatPane, Detail, Outbox, QueueSnapshot, Queued, Source, VisibleQueue};
use desktop_transcript::QueueUpdate;
use gpui::Context;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashSet;

#[cfg(test)]
mod tests;

#[derive(Debug, PartialEq, Eq)]
enum Update {
    Applied,
    AlreadyCurrent,
    Refresh,
}

impl ChatPane {
    pub(crate) fn live_queue(&mut self, update: &QueueUpdate, cx: &mut Context<Self>) -> bool {
        let Some(detail) = &mut self.detail else {
            return false;
        };
        if self.bot != BotState::Ordinary
            || self.session_id != update.session_id
            || self.api.client.connection_id() != update.connection_id
        {
            return false;
        }
        let accepted = self.outbox.update(cx, |outbox, cx| {
            match outbox.receive_queue(detail, update) {
                Update::Applied => {
                    outbox.publish_queue(None, cx);
                    outbox.drain(cx);
                    true
                }
                Update::AlreadyCurrent => true,
                Update::Refresh => false,
            }
        });
        if accepted {
            cx.notify();
        }
        accepted
    }
}

impl Outbox {
    pub(crate) fn reconcile_live(
        &mut self,
        detail: &mut Detail,
        through: u64,
        cx: &mut Context<Self>,
    ) {
        if !self.live_session(detail) {
            self.reconcile(detail, cx);
            return;
        }
        if !self.install(detail) {
            self.copy_queue(self.queue.revision, detail);
            return;
        }
        if !self.use_live_queue(detail, through) {
            self.reconcile_queue(detail, cx);
            return;
        }
        self.scan_earlier(detail, cx);
        self.drain(cx);
    }

    fn live_session(&self, detail: &Detail) -> bool {
        self.bot == BotState::Ordinary
            && !self.api.client.is_runner()
            && !detail.runner
            && detail.read.is_none()
            && !self.api.session.trim().is_empty()
            && detail.belongs_to(&self.api.session)
            && self.bound_to(&detail.session.server_id, &self.api.session)
    }

    fn receive_queue(&mut self, detail: &mut Detail, update: &QueueUpdate) -> Update {
        if !self.live_session(detail)
            || self.api.client.connection_id() != update.connection_id
            || self.api.session != update.session_id
            || detail.session.server_id != update.server_id
            || update.cursor == 0
        {
            return Update::Refresh;
        }
        let Some(installed) = self.reads.cursor() else {
            return Update::Refresh;
        };
        if detail.event_cursor > installed {
            return Update::Refresh;
        }
        if update.cursor <= self.queue.last_event || update.cursor < installed {
            return if self.copy_queue(self.queue.revision, detail) || self.queue_task.is_some() {
                Update::AlreadyCurrent
            } else {
                Update::Refresh
            };
        }
        self.queue.last_event = update.cursor;
        let Some(queue) = VisibleQueue::decode(update) else {
            self.invalidate_queue();
            return Update::Refresh;
        };
        if update.cursor == installed
            && let Some(current) = &self.queue.visible
            && current.source == Source::Read
            && !same_items(&current.items, &queue.items)
        {
            self.invalidate_queue();
            return Update::Refresh;
        }
        self.invalidate_queue();
        detail.invalidate_summary();
        detail.prompt_queue.clone_from(&queue.items);
        self.queue.visible = Some(queue);
        self.entries.reconcile(detail, QueueSnapshot::Visible);
        Update::Applied
    }

    fn use_live_queue(&mut self, detail: &mut Detail, through: u64) -> bool {
        let Some(queue) = &self.queue.visible else {
            return false;
        };
        if self.queue_task.is_some() || !queue.covers(detail, through) {
            return false;
        }
        self.empty_queue_at =
            (queue.cursor <= detail.event_cursor && queue.items.is_empty() && self.delivery_idle())
                .then_some(detail.event_cursor);
        detail.prompt_queue.clone_from(&queue.items);
        self.entries.reconcile(detail, QueueSnapshot::Ordinary);
        true
    }
}

impl VisibleQueue {
    fn decode(update: &QueueUpdate) -> Option<Self> {
        let rows = update.items.as_array()?;
        let items = Vec::<Queued>::deserialize(&update.items).ok()?;
        Queued::validate(&items, &update.session_id, false).ok()?;
        let mut ids = HashSet::new();
        for (row, item) in rows.iter().zip(&items) {
            if item.session_id.is_none()
                || !ids.insert(item.id.to_ascii_lowercase())
                || !known_source(row)
            {
                return None;
            }
        }
        Some(Self {
            cursor: update.cursor,
            server: update.server_id.clone(),
            items,
            source: Source::Event,
        })
    }

    fn covers(&self, detail: &Detail, through: u64) -> bool {
        if self.source != Source::Event || self.server != detail.session.server_id {
            return false;
        }
        if self.cursor > detail.event_cursor {
            return true;
        }
        if detail.event_cursor > through.max(self.cursor) {
            return false;
        }
        if self.has_echo(detail) {
            return false;
        }
        let mut pending = self.items.iter().filter(|item| !item.waiting_on_tool());
        for item in &detail.prompt_queue {
            if !pending.next().is_some_and(|queued| same_item(queued, item)) {
                return false;
            }
        }
        pending.next().is_none()
    }
}

fn same_items(left: &[Queued], right: &[Queued]) -> bool {
    left.len() == right.len() && left.iter().zip(right).all(|(a, b)| same_item(a, b))
}

fn same_item(left: &Queued, right: &Queued) -> bool {
    left.id == right.id
        && left.session_id == right.session_id
        && left.attribution == right.attribution
        && left.text == right.text
        && left.attachments == right.attachments
        && left.created_at == right.created_at
        && left.visible() == right.visible()
        && left.waiting_on_tool() == right.waiting_on_tool()
}

fn known_source(row: &Value) -> bool {
    if row
        .get("origin")
        .is_some_and(|origin| !matches!(origin.as_str(), Some("system" | "user")))
        || row
            .get("steered")
            .is_some_and(|steered| !steered.is_boolean())
        || row.get("sentByAgentId").is_some()
        || row.get("sentByAgentMachineId").is_some()
    {
        return false;
    }
    row.get("attribution").is_none_or(|source| {
        source["kind"] == "app" && source["viewId"].is_string() && source["plugin"].is_string()
    })
}
