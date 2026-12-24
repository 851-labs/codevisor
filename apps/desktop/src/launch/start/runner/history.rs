use super::Identity;
use anyhow::{Context, Result, ensure};
use desktop_core::Client;
use serde::{Deserialize, de::IgnoredAny};

const HISTORY_PAGE_LIMIT: usize = 64;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Transcript {
    items: Vec<Item>,
    has_newer: bool,
    has_more: bool,
    next_before: Option<String>,
    #[serde(rename = "eventCursor")]
    _event_cursor: u64,
    #[serde(rename = "stateUpdates")]
    _state_updates: Vec<IgnoredAny>,
    #[serde(rename = "setupActivities")]
    _setup_activities: Vec<IgnoredAny>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    session_id: String,
    role: Role,
    message_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Role {
    User,
    Assistant,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Queued {
    session_id: String,
    id: String,
}

impl Transcript {
    pub(super) async fn received(
        mut self,
        client: &Client,
        path: &str,
        ids: &Identity,
        queue: &[Queued],
    ) -> Result<bool> {
        ensure!(
            queue
                .iter()
                .all(|item| item.session_id == ids.session && !item.id.is_empty()),
            "The runner returned an invalid queue for this chat."
        );
        let queued = queue.iter().any(|item| item.id == ids.message);
        let mut before = None;
        loop {
            let next = self.validate(ids, before)?;
            if queued
                || self.items.iter().any(|item| {
                    matches!(item.role, Role::User)
                        && item.message_id.as_deref() == Some(ids.message.as_str())
                })
            {
                return Ok(true);
            }
            let Some(cursor) = next else {
                return Ok(false);
            };
            before = Some(cursor);
            let url = format!("{path}/transcript?before={cursor}&limit={HISTORY_PAGE_LIMIT}");
            self = client.get(&url).await?;
        }
    }

    fn validate(&self, ids: &Identity, before: Option<u64>) -> Result<Option<u64>> {
        ensure!(
            self.items.iter().all(|item| item.session_id == ids.session),
            "The runner returned another chat’s transcript."
        );
        ensure!(
            self.has_newer == before.is_some() && self.has_more == self.next_before.is_some(),
            "The runner returned an incomplete transcript."
        );
        let Some(next) = &self.next_before else {
            return Ok(None);
        };
        let cursor = next.parse().context("Invalid transcript cursor.")?;
        ensure!(
            before.is_none_or(|previous| cursor < previous),
            "The runner repeated a transcript page."
        );
        Ok(Some(cursor))
    }
}
