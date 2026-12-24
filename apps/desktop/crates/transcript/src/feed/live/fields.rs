use super::Event;
use crate::model::History;
use chrono::DateTime;
use serde_json::Value;
use std::sync::Arc;

impl Event {
    pub(super) fn ordered(&self) -> bool {
        let fields = &self.envelope;
        self.previous_event_id.and_then(|id| id.checked_add(1)) == Some(self.id)
            && fields.get("subjectRevision").and_then(Value::as_u64) == Some(self.id)
            && fields
                .get("createdAt")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
            && fields
                .get("serverId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
            && match fields.get("globalEventId") {
                Some(id) => fields.len() == 4 && id.as_u64().is_some_and(|v| v > 0),
                None => fields.len() == 3,
            }
    }

    pub(super) fn visible_queue(&self) -> bool {
        self.payload
            .as_object()
            .is_some_and(|fields| fields.len() == 1)
            && self.payload["queue"].is_array()
    }

    pub(super) fn usage_only(&self) -> bool {
        self.kind == "session.updated"
            && self.payload["sessionUpdate"] == "usage_update"
            && self.payload.get("serverId") == self.envelope.get("serverId")
            && self.payload["used"].is_u64()
            && self.payload.as_object().is_some_and(|fields| {
                fields.iter().all(|(key, value)| match key.as_str() {
                    "sessionUpdate" | "serverId" => true,
                    "used"
                    | "size"
                    | "inputTokens"
                    | "outputTokens"
                    | "totalTokens"
                    | "cachedInputTokens"
                    | "reasoningOutputTokens" => value.is_u64(),
                    _ => false,
                })
            })
    }

    pub(super) fn confirm_start(&self, history: &mut History) -> bool {
        if self.kind != "session.updated"
            || self.payload["turnState"] != "started"
            || self.payload.get("serverId") != self.envelope.get("serverId")
            || self.payload["turnId"].as_str().is_none_or(str::is_empty)
            || !self.payload.as_object().is_some_and(|fields| {
                fields.keys().all(|key| {
                    matches!(
                        key.as_str(),
                        "serverId" | "turnState" | "turnId" | "initiatedBy" | "chatItemId"
                    )
                })
            })
        {
            return false;
        }
        let Some(tail) = history.turns.last_mut() else {
            return false;
        };
        let item = &tail.item;
        if item.role != "assistant"
            || !item.is_generating
            || item.session_id != self.subject_id
            || item.id.is_empty()
            || self.payload["chatItemId"] != item.id
            || item.stop_reason.is_some()
            || item.ended_at.is_some()
        {
            return false;
        }
        if let Some(start) = self.envelope.get("createdAt").and_then(Value::as_str)
            && let Ok(time) = DateTime::parse_from_rfc3339(start)
            && item
                .started_at
                .as_deref()
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .is_none_or(|earlier| time < earlier)
        {
            Arc::make_mut(tail).item.started_at = Some(start.to_owned());
        }
        history.apply_account_event(&self.kind, &self.payload);
        true
    }
}
