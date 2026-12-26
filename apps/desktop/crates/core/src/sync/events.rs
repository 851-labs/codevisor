use super::{Delta, IdentityMismatch, Update, valid_id};
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use std::{future::pending, time::Duration};
use tokio::time::{Instant, sleep_until};

const MCP_RELOAD_DELAY: Duration = Duration::from_millis(150);

pub(super) struct Events<'a> {
    server_id: &'a str,
    cursor: u64,
    mcp: Option<McpChange>,
    pub(super) pause: Option<crate::UpdatePause>,
    pub(super) features_changed: bool,
}

struct McpChange {
    id: Option<String>,
    due: Instant,
}

impl<'a> Events<'a> {
    pub(super) fn new(server_id: &'a str, cursor: u64) -> Self {
        Self {
            server_id,
            cursor,
            mcp: None,
            pause: None,
            features_changed: false,
        }
    }

    pub(super) fn decode(&mut self, bytes: &[u8]) -> Result<Option<Update>> {
        let event: Envelope = serde_json::from_slice(bytes)?;
        ensure!(
            event.server_id.as_str() == Some(self.server_id),
            IdentityMismatch
        );
        if event.kind == "snapshot_required" {
            bail!("The server requested a fresh snapshot");
        }
        if event.kind == "keepalive" {
            ensure!(event.id == self.cursor, "Missed updates");
            return Ok(None);
        }
        if event.id <= self.cursor {
            return Ok(None);
        }
        ensure!(
            event
                .previous_event_id
                .is_none_or(|prior| prior == self.cursor),
            "Missed updates"
        );

        let update = match event.kind {
            "navigation.changed" => Some(navigation(bytes, event.id)?),
            "workspace.updated" => incomplete_restore(bytes, self.server_id),
            "bot.updated" => Some(Update::Bots),
            "harness.auth.updated" | "harness.account.updated" | "harness.lifecycle.updated" => {
                Some(Update::Catalog)
            }
            "harness.notice" => payload(bytes).ok().map(Update::HarnessNotice),
            "server.features.updated" => {
                self.features_changed = true;
                None
            }
            "firstRun.updated" => Some(Update::FirstRun),
            "restart.drain.updated" => {
                self.pause = payload(bytes).ok();
                None
            }
            "update.run.updated" => Some(Update::UpdateRun),
            "update.changed" => availability(bytes),
            "sync.changed" => Some(settings(bytes)),
            "mcp.updated" => {
                let id = payload::<Mcp>(bytes).ok().map(|mcp| mcp.id);
                self.record_mcp(id.filter(|id| valid_id(id)));
                None
            }
            "plugin.subscriptions.updated" => {
                let session_id = payload::<Subscriptions>(bytes)
                    .ok()
                    .map(|change| change.session_id);
                Some(Update::PluginSubscriptions {
                    session_id: session_id.filter(|id| valid_id(id)),
                })
            }
            _ => None,
        };
        self.cursor = event.id;
        Ok(update)
    }

    pub(super) async fn mcp_due(&self) {
        match &self.mcp {
            Some(change) => sleep_until(change.due).await,
            None => pending().await,
        }
    }

    pub(super) fn take_mcp(&mut self) -> Option<Update> {
        self.mcp.take().map(|change| Update::Mcp { id: change.id })
    }

    fn record_mcp(&mut self, mut id: Option<String>) {
        if self.mcp.as_ref().is_some_and(|prior| prior.id != id) {
            id = None;
        }
        self.mcp = Some(McpChange {
            id,
            due: Instant::now() + MCP_RELOAD_DELAY,
        });
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Envelope<'a> {
    id: u64,
    kind: &'a str,
    #[serde(default)]
    server_id: serde_json::Value,
    previous_event_id: Option<u64>,
}

#[derive(Deserialize)]
struct Mcp {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Subscriptions {
    session_id: String,
}

fn payload<'a, T: Deserialize<'a>>(bytes: &'a [u8]) -> serde_json::Result<T> {
    #[derive(Deserialize)]
    struct Frame<T> {
        payload: T,
    }

    serde_json::from_slice::<Frame<T>>(bytes).map(|frame| frame.payload)
}

fn incomplete_restore(bytes: &[u8], server: &str) -> Option<Update> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Frame {
        subject_id: String,
        payload: Restored,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Restored {
        id: String,
        server_id: String,
        project_id: String,
        created_at: String,
        is_archived: bool,
        archive_restore_incomplete: bool,
    }

    let Frame {
        subject_id,
        payload: ws,
    } = serde_json::from_slice(bytes).ok()?;
    (ws.archive_restore_incomplete
        && !ws.is_archived
        && ws.server_id == server
        && ws.id == subject_id
        && valid_id(&ws.id)
        && valid_id(&ws.project_id)
        && valid_id(&ws.created_at))
    .then_some(Update::ArchiveRestoreIncomplete {
        workspace: ws.id,
        project: ws.project_id,
        created_at: ws.created_at,
    })
}

fn navigation(bytes: &[u8], event_id: u64) -> Result<Update> {
    let delta: Delta = payload(bytes).context("Refreshing workspace list")?;
    ensure!(
        event_id == delta.changes.event_cursor,
        "Invalid navigation cursor"
    );
    Ok(Update::Delta(Box::new(delta)))
}

fn availability(bytes: &[u8]) -> Option<Update> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Availability {
        channel: String,
        update_available: bool,
    }
    let change: Availability = payload(bytes).ok()?;
    Some(Update::Availability {
        channel: change.channel,
        available: change.update_available,
    })
}

fn settings(bytes: &[u8]) -> Update {
    #[derive(Deserialize)]
    struct Namespace<'a> {
        namespace: &'a str,
    }
    match payload::<Namespace<'_>>(bytes)
        .ok()
        .map(|change| change.namespace)
    {
        Some("feature-flags") => Update::FeatureFlags,
        Some("harnesses") => Update::HarnessSettings,
        Some("codevisor-skills") => Update::Skills,
        Some("sandbox-accounts" | "sandbox-profiles") => Update::SandboxProfiles,
        Some("sandbox-records") => Update::SandboxRecords,
        Some("client-preferences") => Update::Preferences,
        Some("workspace-sections") => Update::WorkspaceSections,
        Some("bot-sections") => Update::BotSections,
        None | Some("") => Update::LegacySettings,
        Some(_) => Update::Settings,
    }
}

#[cfg(test)]
mod tests;
