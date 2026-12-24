use super::{Desk, REVIEW, Workspace, same_workspace};
use crate::desk::runner;
use anyhow::{Context as _, Result, ensure};
use desktop_core::{
    Client,
    navigation::{Machine, Navigation},
    segment,
    sync::verified_navigation,
};
use desktop_inspector::InspectorProfile;
use futures_util::{StreamExt, TryStreamExt, stream};
use gpui::App;
use serde::de::IgnoredAny;
use std::collections::BTreeMap;
use uuid::Uuid;

#[cfg(test)]
mod tests;

const WORKING: &str = "Wait for the sandbox chat to finish before archiving.";
const QUEUED: &str =
    "Wait for queued messages to finish or remove them before archiving this sandbox.";
const EDITS: &str = "Save or discard unsaved file edits before archiving this sandbox.";
const DRAFT: &str = "Send or remove unsent chat messages before archiving this sandbox.";

#[derive(Clone, PartialEq, Eq)]
pub(super) struct RunnerArchive {
    chats: BTreeMap<Uuid, (String, String)>,
}

impl RunnerArchive {
    pub(super) fn capture(nav: &Navigation, device: &str, expected: &Workspace) -> Result<Self> {
        let ws = runner::workspace(nav, device, &expected.id).context(REVIEW)?;
        ensure!(same_workspace(expected, ws), REVIEW);
        let main = ws.main_session_id.as_deref().context(REVIEW)?;
        runner::chat(nav, device, &ws.id, main).context(REVIEW)?;
        let mut chats = BTreeMap::new();
        for session in &nav.sessions {
            let id = Uuid::parse_str(&session.id)
                .ok()
                .filter(|id| !id.is_nil())
                .context(REVIEW)?;
            ensure!(
                session.server_id.as_deref() == Some(device)
                    && session.project_id.eq_ignore_ascii_case(&ws.project_id)
                    && session.workspace_id.as_ref() == Some(&ws.id)
                    && session.cwd == ws.root_directory
                    && session.harness_id == "codex"
                    && !session.is_archived
                    && !session.created_at.is_empty(),
                REVIEW
            );
            ensure!(session.sidebar_state != "inProgress", WORKING);
            let previous = chats.insert(id, (session.id.clone(), session.created_at.clone()));
            ensure!(previous.is_none(), REVIEW);
        }
        Ok(Self { chats })
    }

    pub(super) fn check_local(&self, desk: &Desk, cx: &App) -> Result<()> {
        ensure!(
            !InspectorProfile::has_unsaved_edits(
                desk.files.as_ref(),
                desk.client.connection_id(),
                cx
            ),
            EDITS
        );
        let profile = desk.profile.read(cx);
        let storage = desk.owner.chat_storage();
        let instance = desk.client.machine_scope(&desk.machine).context(REVIEW)?;
        for (id, _) in self.chats.values() {
            ensure!(
                !profile.drafts.has_outbox(&storage, Some(&instance), id)
                    && profile
                        .drafts
                        .chat(&storage, id)
                        .is_none_or(|draft| draft.is_empty()),
                DRAFT
            );
        }
        Ok(())
    }

    pub(super) async fn verify(
        &self,
        client: &Client,
        machine: &Machine,
        expected: &Workspace,
    ) -> Result<()> {
        let device = client.runner_device().context(REVIEW)?;
        client.verify_runner().await?;
        let paths: Vec<_> = self
            .chats
            .values()
            .map(|(id, _)| format!("/v1/sessions/{}/queue", segment(id)))
            .collect();
        let requests = paths.into_iter().map(|path| {
            let client = client.clone();
            async move {
                let pending: Vec<IgnoredAny> = client.get(&path).await?;
                ensure!(pending.is_empty(), QUEUED);
                Ok::<_, anyhow::Error>(())
            }
        });
        stream::iter(requests)
            .buffer_unordered(4)
            .try_collect::<Vec<_>>()
            .await?;
        let nav = verified_navigation(client.clone(), machine).await?;
        ensure!(*self == Self::capture(&nav, device, expected)?, REVIEW);
        Ok(())
    }
}
