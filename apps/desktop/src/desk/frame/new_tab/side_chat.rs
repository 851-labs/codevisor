use super::{Content, Desk, Destination, Frame, TabCheckout};
use crate::{
    desk::frame::{active_workspace, file::local_checkout, one},
    drafts::side_storage,
    launch::Launcher,
};
use anyhow::{Context as _, Result, ensure};
use desktop_core::navigation::{AgentCheckout, Navigation};
use gpui::{App, Context, Entity, Window};
use std::path::Path;

pub(super) fn checkout(
    nav: &Navigation,
    machine: &str,
    source: &Destination,
) -> Result<TabCheckout> {
    let ws = active_workspace(nav, machine, &source.workspace)?;
    let pane = nav
        .pane(&source.pane)
        .context("Missing Side Chat source.")?;
    let checkout = ws
        .default_checkout_id
        .as_deref()
        .filter(|id| !id.trim().is_empty())
        .and_then(|id| local_checkout(nav, ws, id))
        .context("Side Chat needs one active local workspace checkout.")?;
    let root = checkout.path.as_str();
    ensure!(
        ws.root_directory.as_deref().is_none_or(|path| path == root)
            && nav.directory(ws, Some(pane)) == Some(root)
            && one(nav.checkouts.iter().filter(|item| {
                item.server_id.as_deref() == Some(machine)
                    && item.retired_at.is_none()
                    && item.path == root
            }))
            .is_some(),
        "The Side Chat workspace and source directories do not match."
    );
    let expected = AgentCheckout {
        root,
        id: Some(&checkout.id),
    };
    for session in [pane.session_id(), ws.main_session_id.as_deref()]
        .into_iter()
        .flatten()
    {
        ensure!(
            nav.agent_checkout(machine, session) == Some(expected)
                && nav.session(session).is_some_and(|chat| {
                    chat.workspace_id.as_ref() == Some(&ws.id) && chat.project_id == ws.project_id
                }),
            "The chat is outside the active workspace checkout."
        );
    }
    if pane.session_id().is_none() {
        ensure!(
            pane.checkout_id
                .as_ref()
                .is_some_and(|id| id.eq_ignore_ascii_case(&checkout.id))
                && pane
                    .resource_id
                    .as_ref()
                    .is_some_and(|path| Path::new(path).starts_with(root)),
            "The file is outside the active workspace checkout."
        );
    }
    TabCheckout::open(checkout)
}

impl Desk {
    pub(super) fn side_chat_view(
        &self,
        spec: &Frame,
        checkout: &TabCheckout,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<Content> {
        let ws = self.workspace().context("Missing Side Chat workspace.")?;
        let pane = self.current().context("Missing Side Chat pane.")?;
        let drafts = &self.profile.read(cx).drafts;
        let storage = side_storage(&self.owner, &ws.id);
        ensure!(
            spec.matches_worktree(&self.client)
                && drafts.memory_only()
                && drafts.launcher(&storage, Some(&pane.id)).is_none()
                && self.state.preferred_model.is_none()
                && pane.workspace_id == ws.id
                && pane.checkout_id.as_ref() == Some(&checkout.id)
                && self.prepare_side_chat(pane, ws, cx),
            "Side Chat requires a fresh, isolated worktree launcher."
        );
        if spec.inspector_tab().is_some() {
            ensure!(
                self.file_checkout().is_some_and(|files| {
                    files.root == checkout.root
                        && files
                            .id
                            .as_ref()
                            .is_some_and(|id| id.eq_ignore_ascii_case(&checkout.id))
                }),
                "The Files inspector is outside the Side Chat checkout."
            );
        }
        let content = self
            .new_chat_view(pane, ws, None, window, cx)
            .context("Could not open the Side Chat launcher.")?;
        let Content::New(launcher) = &content else {
            anyhow::bail!("Missing Side Chat launcher.");
        };
        let mut reserved = pane.clone();
        reserved.resource_kind = Some("session".into());
        reserved.resource_id = launcher.read(cx).pending_session().map(str::to_owned);
        ensure!(
            reserved.session_id().is_some()
                && launcher.update(cx, |view, cx| view.reconcile_pane(Some(&reserved), cx)),
            "Could not bind the in-memory Side Chat reservation."
        );
        Ok(content)
    }

    pub(super) fn side_chat_reservation(
        &self,
        selected: &Destination,
        launcher: &Entity<Launcher>,
        cx: &App,
    ) -> Result<String> {
        let view = launcher.read(cx);
        let reservation = view
            .pending_session()
            .context("Missing Side Chat reservation.")?;
        let drafts = &self.profile.read(cx).drafts;
        let storage = side_storage(&self.owner, &selected.workspace);
        ensure!(
            view.connection() == Some(self.client.connection_id())
                && view.models_ready()
                && !view.copying_attachments()
                && self.nav.session(reservation).is_none()
                && self.nav.pane_for_session(reservation).is_none()
                && drafts.memory_only()
                && drafts
                    .launcher(&storage, Some(&selected.pane))
                    .is_some_and(|draft| {
                        draft.is_reserved_for(reservation) && !draft.has_content()
                    }),
            "The Side Chat launcher is no longer empty or bound to this worktree."
        );
        Ok(reservation.to_owned())
    }
}
