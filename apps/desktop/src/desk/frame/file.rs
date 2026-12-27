use super::{Content, Desk, Destination, active_workspace, one, worktree_pane};
use anyhow::{Context as _, Result, ensure};
use desktop_core::navigation::{Checkout, Navigation, Workspace};
use gpui::{App, Window};
use std::path::{Component, Path};
use uuid::Uuid;

impl Desk {
    pub(super) fn frame_file_ready(
        &self,
        target: &Destination,
        preview: bool,
        window: &mut Window,
        cx: &mut App,
    ) -> Result<bool> {
        let Some(Content::File(pane, view)) = self.views.get(&target.pane) else {
            anyhow::bail!("The selected tab is unavailable.");
        };
        ensure!(
            pane.workspace_id == target.workspace && self.nav.pane(&target.pane) == Some(pane),
            "The file tab changed during rendering."
        );
        let path = pane.resource_id.as_deref().context("Missing file path.")?;
        if !preview {
            return view.read(cx).prepare_source_frame(path, window, cx);
        }
        ensure!(
            Path::new(path).extension().is_some_and(|ext| {
                ["md", "markdown", "mdx"]
                    .iter()
                    .any(|name| ext.eq_ignore_ascii_case(name))
            }),
            "Preview needs a Markdown file."
        );
        view.update(cx, |file, cx| file.prepare_markdown_frame(path, window, cx))
    }
}

pub(super) fn file_destination(nav: &Navigation, machine: &str, id: Uuid) -> Result<Destination> {
    let pane = worktree_pane(nav, id)?;
    ensure!(
        pane.provider_id == "codevisor"
            && pane.pane_type == "file"
            && pane.resource_kind.as_deref() == Some("file")
            && pane
                .resource_server_id
                .as_deref()
                .is_none_or(|v| v == machine),
        "Choose a local file tab."
    );
    let ws = active_workspace(nav, machine, &pane.workspace_id)?;
    let checkout = |id: &str| local_checkout(nav, ws, id).map(|c| Path::new(&c.path));
    let declared = pane
        .checkout_id
        .as_deref()
        .and_then(checkout)
        .context("The file needs a unique, active checkout.")?;
    let name = pane.resource_id.as_deref().context("Missing file path.")?;
    let path = Path::new(name);
    let root = if path.starts_with(declared) {
        declared
    } else {
        let main = one(nav.sessions.iter().filter(|s| {
            ws.main_session_id
                .as_deref()
                .is_some_and(|id| !id.is_empty() && s.id.eq_ignore_ascii_case(id))
        }))
        .filter(|s| {
            !s.is_archived
                && s.server_id.as_deref() == Some(machine)
                && s.project_id == ws.project_id
                && s.workspace_id.as_ref() == Some(&ws.id)
        })
        .context("The file is outside the tab's checkout.")?;
        main.checkout_id
            .as_deref()
            .and_then(checkout)
            .filter(|root| main.cwd.as_deref().map(Path::new) == Some(*root))
            .context("The chat checkout is unavailable.")?
    };
    ensure!(
        root.is_absolute()
            && root.parent().is_some()
            && !path.components().any(|p| p == Component::ParentDir)
            && path.starts_with(root)
            && desktop_inspector::preview::Kind::media(name).is_none()
            && root.canonicalize()? == root
            && path.canonicalize()? == path
            && regular_document(path)?,
        "Expected a text file inside the local checkout."
    );
    Ok(Destination {
        workspace: ws.id.clone(),
        pane: pane.id.clone(),
    })
}

pub(super) fn local_checkout<'a>(
    nav: &'a Navigation,
    ws: &Workspace,
    id: &str,
) -> Option<&'a Checkout> {
    one(nav
        .checkouts
        .iter()
        .filter(|c| !id.is_empty() && c.id.eq_ignore_ascii_case(id)))
    .filter(|c| {
        c.server_id.as_ref() == Some(&ws.server_id)
            && c.project_id.as_ref() == Some(&ws.project_id)
            && c.retired_at.is_none()
    })
}

fn regular_document(path: &Path) -> std::io::Result<bool> {
    use std::os::unix::fs::MetadataExt;
    let meta = path.symlink_metadata()?;
    Ok(meta.is_file() && meta.nlink() == 1 && meta.len() <= 128 * 1024)
}
