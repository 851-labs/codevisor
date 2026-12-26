use super::Synced;
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[cfg(test)]
mod tests;

const ANALYTICS: &str = "shareAnalytics";
const REPORTS: &str = "shareCrashReports";
const RETENTION: &str = "archivedChatRetention";

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Ord, PartialOrd, Serialize, Deserialize)]
pub(super) enum Retention {
    #[serde(rename = "7-days")]
    Week,
    #[default]
    #[serde(rename = "30-days")]
    Month,
    #[serde(rename = "90-days")]
    Quarter,
    #[serde(rename = "never")]
    Never,
}

impl Retention {
    pub const ALL: [Self; 4] = [Self::Week, Self::Month, Self::Quarter, Self::Never];

    pub fn label(self) -> &'static str {
        match self {
            Self::Week => "After 7 days",
            Self::Month => "After 30 days",
            Self::Quarter => "After 90 days",
            Self::Never => "Never",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OfflineChoices {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) last_seen: Option<Choices>,
    #[serde(skip_serializing_if = "Choices::empty")]
    pub(super) pending: Choices,
}

impl OfflineChoices {
    pub(crate) fn empty(&self) -> bool {
        self.last_seen.is_none() && self.pending.empty()
    }

    pub(super) fn visible(&self, live: Option<Choices>) -> Choices {
        live.or(self.last_seen)
            .unwrap_or_default()
            .with(self.pending)
    }

    pub(super) fn discard(&mut self, expected: Choices) {
        if self.pending == expected {
            self.pending = Choices::default();
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Choices {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub share_analytics: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub share_crash_reports: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub archived_chat_retention: Option<Retention>,
}

impl Choices {
    pub fn read(document: &Synced) -> Result<Self> {
        let field = |key| {
            let mut matches = document.entries.iter().filter(|e| e.key == key);
            let value = matches.next().filter(|e| !e.deleted).map(|e| &e.value);
            ensure!(
                matches.next().is_none(),
                "Conflicting settings. Refresh and try again."
            );
            Ok::<_, anyhow::Error>(value)
        };
        Ok(Self {
            share_analytics: field(ANALYTICS)?.map(bool::deserialize).transpose()?,
            share_crash_reports: field(REPORTS)?.map(bool::deserialize).transpose()?,
            archived_chat_retention: field(RETENTION)?.map(Retention::deserialize).transpose()?,
        })
    }

    pub fn empty(&self) -> bool {
        *self == Self::default()
    }

    pub fn with(self, changes: Self) -> Self {
        Self {
            share_analytics: changes.share_analytics.or(self.share_analytics),
            share_crash_reports: changes.share_crash_reports.or(self.share_crash_reports),
            archived_chat_retention: changes
                .archived_chat_retention
                .or(self.archived_chat_retention),
        }
    }

    pub fn shortens(self, current: Self) -> bool {
        self.archived_chat_retention
            .is_some_and(|new| new < current.archived_chat_retention.unwrap_or_default())
    }

    pub fn review(self, current: Self) -> String {
        let mut lines = vec![];
        let status = |v| if v { "On" } else { "Off" };
        for (label, new, old) in [
            (
                "Share usage analytics",
                self.share_analytics,
                current.share_analytics,
            ),
            (
                "Send crash and error reports",
                self.share_crash_reports,
                current.share_crash_reports,
            ),
        ] {
            if let Some(new) = new {
                lines.push(summary(label, status(old.unwrap_or(true)), status(new)));
            }
        }
        if let Some(retention) = self.archived_chat_retention {
            lines.push(summary(
                "Delete archived chats",
                current.archived_chat_retention.unwrap_or_default().label(),
                retention.label(),
            ));
        }
        lines.join("\n")
    }

    pub fn updates(
        self,
        shown: &Synced,
        live: &Synced,
        now: u64,
        device: &str,
    ) -> Result<Vec<Value>> {
        Self::read(live)?;
        let mut entries = vec![];
        for (key, value) in [
            (ANALYTICS, json!(self.share_analytics)),
            (REPORTS, json!(self.share_crash_reports)),
            (RETENTION, json!(self.archived_chat_retention)),
        ] {
            if value.is_null() || live.get(key) == &value {
                continue;
            }
            ensure!(
                shown.record(key) == live.record(key),
                "Settings changed on another machine. Refresh and review them again."
            );
            entries.push(live.entry(key, &value, now, device));
        }
        Ok(entries)
    }
}

fn summary(key: &str, old: &str, new: &str) -> String {
    if old == new {
        format!("{key}  ·  {new} (unchanged)")
    } else {
        format!("{key}  ·  {old} → {new}")
    }
}
