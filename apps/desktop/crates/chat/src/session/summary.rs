use super::{Detail, Summary};
use desktop_transcript::SessionSummaryUpdate;
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value};
use std::fmt;

pub(super) struct TitleBaseline {
    fields: Map<String, Value>,
    title: String,
    cursor: Option<u64>,
}

impl fmt::Debug for TitleBaseline {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("TitleBaseline(<redacted>)")
    }
}

pub(super) fn hydrate<'de, D: Deserializer<'de>>(input: D) -> Result<Summary, D::Error> {
    let raw = Value::deserialize(input)?;
    let mut session = Summary::deserialize(&raw).map_err(serde::de::Error::custom)?;
    session.title_baseline = TitleBaseline::new(raw).map(Box::new);
    Ok(session)
}

impl Detail {
    pub(crate) fn invalidate_summary(&mut self) {
        self.session.title_baseline = None;
    }

    pub(crate) fn accept_rename(&mut self, update: &SessionSummaryUpdate) -> bool {
        if self.runner
            || self.read.is_some()
            || self.running()
            || self.waiting_for_user()
            || !self.prompt_queue.is_empty()
            || self.update_gate.is_some()
            || self.auto_resume.is_some()
        {
            return false;
        }
        self.session
            .title_baseline
            .as_mut()
            .is_some_and(|baseline| baseline.advance(self.event_cursor, update))
    }
}

impl TitleBaseline {
    fn new(raw: Value) -> Option<Self> {
        let Value::Object(mut fields) = raw else {
            return None;
        };
        let Value::String(title) = fields.remove("title")? else {
            return None;
        };
        if title.trim().is_empty() || !complete_summary(&fields) {
            return None;
        }
        Some(Self {
            fields,
            title,
            cursor: None,
        })
    }

    fn advance(&mut self, hydrated: u64, update: &SessionSummaryUpdate) -> bool {
        let Some(fields) = update.summary.as_object() else {
            return false;
        };
        let Some(title) = fields.get("title").and_then(Value::as_str) else {
            return false;
        };
        if self.cursor.unwrap_or(hydrated).checked_add(1) != Some(update.cursor)
            || title.trim().is_empty()
            || title == self.title
            || fields.len() != self.fields.len() + 1
            || !self
                .fields
                .iter()
                .all(|(key, value)| fields.get(key) == Some(value))
        {
            return false;
        }
        title.clone_into(&mut self.title);
        self.cursor = Some(update.cursor);
        true
    }
}

fn complete_summary(fields: &Map<String, Value>) -> bool {
    let required = [
        "id",
        "projectId",
        "serverId",
        "harnessId",
        "workspaceId",
        "cwd",
        "origin",
        "createdAt",
        "sidebarState",
        "sidebarStateChangedAt",
        "latestAttentionSequence",
        "lastSeenAttentionSequence",
        "unreadCount",
        "hasUnreadError",
        "actionRequired",
        "pendingPlanApproval",
        "usage",
    ];
    required.iter().all(|key| fields.contains_key(*key))
        && fields.iter().all(|(key, value)| match key.as_str() {
            "id"
            | "projectId"
            | "serverId"
            | "harnessId"
            | "workspaceId"
            | "cwd"
            | "createdAt"
            | "sidebarStateChangedAt"
            | "updatedAt"
            | "harnessAccountId"
            | "worktreeName"
            | "checkoutId"
            | "createdByAgentId"
            | "createdByAgentMachineId"
            | "forkedFromAgentId"
            | "forkedFromAgentMachineId" => value.as_str().is_some_and(|s| !s.trim().is_empty()),
            "agentSessionId" => value.is_string(),
            "origin" => matches!(value.as_str(), Some("codevisor" | "imported")),
            "createdBy" => matches!(value.as_str(), Some("user" | "agent")),
            "sidebarState" => matches!(value.as_str(), Some("idle" | "unread" | "errored")),
            "latestAttentionSequence" | "lastSeenAttentionSequence" | "unreadCount" => {
                value.is_u64()
            }
            "hasUnreadError" | "isDetached" => value.is_boolean(),
            "actionRequired" | "pendingPlanApproval" => value.as_bool() == Some(false),
            "configSelections" | "unavailableConfigSelections" | "labels" => value
                .as_object()
                .is_some_and(|map| map.values().all(Value::is_string)),
            "usage" => known_usage(value),
            _ => false,
        })
}

fn known_usage(value: &Value) -> bool {
    value.as_object().is_some_and(|usage| {
        usage.iter().all(|(key, value)| match key.as_str() {
            "used"
            | "size"
            | "inputTokens"
            | "cachedInputTokens"
            | "outputTokens"
            | "reasoningOutputTokens"
            | "totalTokens"
            | "costAmount" => value.is_number(),
            "costCurrency" => value.is_string(),
            "costKind" => matches!(value.as_str(), Some("reported" | "estimated")),
            _ => false,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn debug_never_exposes_the_hydrated_summary() {
        let baseline = TitleBaseline {
            fields: Map::from_iter([
                ("labels".into(), json!({"private":"sensitive label"})),
                (
                    "configSelections".into(),
                    json!({"model":"sensitive config"}),
                ),
            ]),
            title: "sensitive title".into(),
            cursor: Some(12),
        };
        assert_eq!(format!("{baseline:?}"), "TitleBaseline(<redacted>)");
        assert_eq!(format!("{baseline:#?}"), "TitleBaseline(<redacted>)");
    }
}
