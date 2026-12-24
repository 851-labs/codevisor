mod server;
#[cfg(test)]
mod tests;

use std::collections::HashSet;

use anyhow::{Context, Result, ensure};
use desktop_core::{Client, background};
use gpui::{App, AsyncWindowContext, PromptButton, PromptLevel, Window};
use gpui_component::{WindowExt, notification::Notification};

use self::server::{Chat, Server, Snapshot};
use crate::{catalog::Project, paths};

pub fn offer_session_import(client: Client, project_id: String, window: &mut Window, cx: &mut App) {
    window
        .spawn(cx, async move |cx| {
            let source = client.clone();
            let discovery = background(async move { Offer::find(&source, &project_id).await });
            let Ok(Some(offer)) = discovery.await else {
                return;
            };

            let choice = offer.prompt(cx).await;
            if let Err(error) =
                background(async move { offer.respond(choice, &client).await }).await
            {
                let _ = cx.update(|window, cx| {
                    window.push_notification(
                        Notification::error(error.to_string()).title("Couldn’t Import Chats"),
                        cx,
                    );
                });
            }
        })
        .detach();
}

struct Offer {
    project: Project,
    chats: Vec<Chat>,
}

impl Offer {
    async fn find(server: &impl Server, id: &str) -> Result<Option<Self>> {
        let mut snapshot = server.snapshot(id).await?;
        let mut chats = Vec::new();
        let mut scanned = HashSet::new();
        for harness in server.harnesses().await? {
            if !harness.ready() || !scanned.insert(harness.id.clone()) {
                continue;
            }
            let Ok(sessions) = server.agent_sessions(&harness.id).await else {
                continue;
            };
            chats.extend(
                sessions
                    .into_iter()
                    .filter_map(|session| snapshot.candidate(&harness.id, session)),
            );
        }
        Ok((!chats.is_empty()).then_some(Self {
            project: snapshot.project,
            chats,
        }))
    }

    async fn prompt(&self, cx: &mut AsyncWindowContext) -> Option<usize> {
        let response = cx
            .update(|window, cx| {
                if window.has_active_prompt() {
                    return None;
                }
                Some(window.prompt(
                    PromptLevel::Info,
                    "Import Existing Chats?",
                    Some(&self.message()),
                    &[PromptButton::ok("Import"), PromptButton::cancel("Not Now")],
                    cx,
                ))
            })
            .ok()??;
        response.await.ok()
    }

    fn message(&self) -> String {
        let count = self.chats.len();
        let noun = if count == 1 { "chat" } else { "chats" };
        format!(
            "Codevisor found {count} existing agent {noun} in “{}”. Import them to continue those conversations here.",
            self.project.name
        )
    }

    async fn respond(self, choice: Option<usize>, server: &impl Server) -> Result<()> {
        if choice != Some(0) {
            return Ok(());
        }
        let Snapshot { project, known } = server
            .snapshot(&self.project.id)
            .await
            .context("Couldn’t verify the project. No chats were imported.")?;
        ensure!(
            project.machine() == self.project.machine()
                && paths::same_folder(project.path(), self.project.path()),
            "The project location changed."
        );
        let mut failed = 0;
        for chat in self.chats {
            if known.contains(&chat.id) {
                continue;
            }
            if server
                .create_session(&chat.body(&project.id))
                .await
                .is_err()
            {
                failed += 1;
            }
        }
        let noun = if failed == 1 { "chat" } else { "chats" };
        ensure!(
            failed == 0,
            "Couldn’t import {failed} {noun} in “{}”.",
            project.name
        );
        Ok(())
    }
}
