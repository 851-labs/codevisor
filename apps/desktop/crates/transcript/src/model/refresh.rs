use super::{Block, Content, Details, Item, Key, Turn};
use serde_json::Value;

#[derive(Clone)]
pub(super) struct Progress {
    revision: Option<u64>,
    cursor: u64,
    contiguous: bool,
}

impl Progress {
    pub(super) fn new(revision: u64) -> Self {
        Self {
            revision: Some(revision),
            cursor: 0,
            contiguous: true,
        }
    }

    pub(super) fn details(&mut self, page: &Details) {
        let covered =
            matches!((page.revision, self.revision), (Some(page), Some(seen)) if page <= seen);
        if !covered || page.entries.iter().any(|e| e.revision > self.cursor) {
            self.revision = None;
        }
    }

    pub(super) fn live(&mut self, cursor: u64, payload: &Value) {
        if cursor <= self.cursor
            || payload
                .get("stateRevision")
                .is_some_and(|value| value.as_u64() != Some(cursor))
        {
            self.revision = None;
            return;
        }
        self.contiguous &= self.cursor.checked_add(1) == Some(cursor);
        self.cursor = cursor;
        let advances = match payload["sessionUpdate"].as_str() {
            Some("tool_call" | "tool_call_update" | "agent_thought_chunk") => true,
            Some("agent_message_patch") => {
                payload["generation"] == 0
                    || payload["offset"].as_u64().is_some_and(|offset| offset > 0)
                    || payload["isFinalized"] == true
            }
            _ => false,
        };
        self.revision = self
            .revision
            .filter(|_| advances)
            .and_then(|r| r.checked_add(1));
    }
}

impl Turn {
    pub(super) fn from_page(item: Item, cursor: u64) -> Self {
        let mut turn = Self::new(item);
        turn.progress.cursor = cursor;
        turn
    }

    pub(super) fn same_item(&self, item: &Item) -> bool {
        self.item.id == item.id
            && self.item.session_id == item.session_id
            && self.item.sequence == item.sequence
            && self.item.role == item.role
            && self.item.origin == item.origin
    }

    pub(super) fn summary_key(item: &Item) -> Key {
        let key = item
            .text_resource
            .as_ref()
            .map(|r| &r.entry_key)
            .or(item.message_id.as_ref());
        (
            item.text_position.unwrap_or_default(),
            key.cloned().unwrap_or_default(),
        )
    }

    pub(super) fn same_snapshot(&self, item: &Item) -> bool {
        let same = self.item.same_snapshot(item);
        if !same || item.role != "assistant" {
            return same;
        }
        self.item.message_id == item.message_id
            && self.item.text_resource == item.text_resource
            && self.item.text_position == item.text_position
            && self.item.text_generation == item.text_generation
            && self.item.text_revision == item.text_revision
            && self.item.attachments == item.attachments
            && (item.started_at.is_none() || self.item.started_at == item.started_at)
            && self.item.ended_at == item.ended_at
            && self.item.plan_document == item.plan_document
            && self.item.plan_resource == item.plan_resource
            && self.item.plan_proposed_at == item.plan_proposed_at
            && self.item.plan_resumed_at == item.plan_resumed_at
            && self.matches_summary(item)
    }

    fn matches_summary(&self, item: &Item) -> bool {
        if item.text.is_empty() && item.text_resource.is_none() {
            return self.response().is_none();
        }
        let Some((key, text)) = self.response() else {
            return false;
        };
        *key == Self::summary_key(item)
            && self.blocks[key].revision == item.text_revision.unwrap_or_default()
            && text.text == item.text
            && text.generation == item.text_generation.unwrap_or_default()
            && text.phase == item.phase.as_deref().unwrap_or_default()
    }

    pub(super) fn restore_work(&mut self, previous: &Self) {
        if !self.can_restore(previous) {
            return;
        }
        self.bodies = previous.bodies.clone();
        let Some(changes) = self.confirmed_changes(previous) else {
            return;
        };
        let continuous = previous.progress.contiguous
            && previous.progress.cursor.checked_add(changes) == Some(self.progress.cursor);
        let answer = self
            .response()
            .map(|(key, _)| key.0)
            .filter(|position| previous.item.text_position == Some(*position));
        let mut complete = previous.item.has_details;
        for (key, block) in &previous.blocks {
            if self.blocks.contains_key(key) {
                continue;
            }
            if self.can_keep(key, block, answer, continuous) {
                self.blocks.insert(key.clone(), block.clone());
            } else {
                complete = false;
            }
        }
        if self.item.plan_document.is_some() {
            self.plan_at = previous.plan_at;
        }
        if complete {
            self.earlier = previous.earlier.clone();
        }
        self.finish_hydration();
    }

    fn can_restore(&self, previous: &Self) -> bool {
        previous.item.is_generating
            && previous.item.compaction.is_none()
            && previous.bubble.is_none()
            && previous.mirrored_agents.is_none()
            && self.earlier.is_some()
            && self.item.origin.is_none()
            && self.item.attribution == previous.item.attribution
            && self.item.sent_by_agent_id == previous.item.sent_by_agent_id
            && self.item.sent_by_agent_machine_id == previous.item.sent_by_agent_machine_id
            && !self.item.id.is_empty()
            && !self.item.session_id.is_empty()
            && self.item.revision >= previous.progress.revision.unwrap_or(previous.item.revision)
            && self.progress.cursor >= previous.progress.cursor
    }

    fn can_keep(&self, key: &Key, block: &Block, answer: Option<u64>, continuous: bool) -> bool {
        match &block.content {
            Content::Tool(tool) => {
                !tool.id.is_empty()
                    && key.1.strip_prefix("tool:") == Some(tool.id.as_str())
                    && (self.item.is_generating || tool.settled())
                    && tool.deferred.as_ref().is_none_or(|payload| {
                        super::hydration::valid_source(payload, &self.item.id, key, block.revision)
                    })
                    && tool.apps.iter().all(|app| self.item.apps.contains(app))
                    && tool
                        .generated
                        .as_ref()
                        .is_none_or(|file| self.item.attachments.contains(file))
            }
            Content::Text(_) if !continuous => false,
            Content::Text(_) if block.parent.is_some() => true,
            Content::Text(message) if message.phase == "commentary" => {
                self.item.is_generating || answer.is_some()
            }
            Content::Text(_) => answer.is_some_and(|position| key.0 < position),
            Content::Compaction(_) => false,
        }
    }

    fn confirmed_changes(&self, previous: &Self) -> Option<u64> {
        if self.item.plan_document != previous.item.plan_document
            || self.item.plan_resource != previous.item.plan_resource
            || self.item.apps != previous.item.apps
            || !self.item.cards().eq(previous.item.cards())
        {
            return None;
        }
        let revision = previous.progress.revision?;
        if !previous.item.has_details && revision == previous.item.revision {
            return None;
        }
        let changes = self.answer_changes(previous)? + u64::from(!self.item.is_generating);
        (revision.checked_add(changes)? == self.item.revision).then_some(changes)
    }

    fn answer_changes(&self, previous: &Self) -> Option<u64> {
        let Some((key, block)) = self.blocks.first_key_value() else {
            return previous.response().is_none().then_some(0);
        };
        let Content::Text(text) = &block.content else {
            return None;
        };
        if block.revision > self.progress.cursor {
            return None;
        }
        if let Some(resource) = &self.item.text_resource
            && !resource.contains_units(&self.item.id, text.units)
        {
            return None;
        }
        let Some(old) = previous.blocks.get(key) else {
            return (key.0 > previous.progress.cursor
                && key.0 == block.revision
                && text.generation == 0)
                .then_some(1);
        };
        let Content::Text(prefix) = &old.content else {
            return None;
        };
        if previous.item.text_position == Some(key.0)
            && self.item.message_id != previous.item.message_id
        {
            return None;
        }
        if old.parent.is_some()
            || old.revision > previous.progress.cursor
            || text.generation != prefix.generation
            || text.phase != prefix.phase
        {
            return None;
        }
        if block.revision == old.revision && text.text == prefix.text {
            return Some(0);
        }
        (block.revision > previous.progress.cursor && text.text.starts_with(&prefix.text))
            .then_some(1)
    }
}
