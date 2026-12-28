use super::{Content, Desk, Destination, Frame, active_workspace, one, worktree_pane};
use crate::{layout::Tree, startup::frame::RegisteredFile};
use anyhow::{Context as _, Result, ensure};
use desktop_core::navigation::{Checkout, Navigation, Pane, Workspace};
use desktop_inspector::preview::{Kind, check_frame_image};
use gpui::{App, Window};
use std::path::{Component, Path};
use uuid::Uuid;

#[cfg(test)]
mod tests;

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
        if !preview && Kind::media(path) == Some(Kind::Image) {
            self.verify_image_pane(pane, window, cx)?;
            let file = view.read(cx);
            let tab = FileTab::local(&self.nav, &self.machine.id, pane)?;
            ensure!(
                file.in_directory(&tab.checkout.path),
                "The file checkout changed during rendering."
            );
            let bytes = regular_file_size(Path::new(path))?;
            check_frame_image(path, bytes)?;
            return file.prepare_image_frame(
                &self.client,
                path,
                bytes,
                self.panels.drawer.is_some(),
                window,
                cx,
            );
        }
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

    fn verify_image_pane(&self, pane: &Pane, window: &mut Window, cx: &mut App) -> Result<()> {
        ensure!(
            self.client.is_worktree_preview()
                && self.client.matches_server(
                    &self.machine.id,
                    self.machine.machine_id.as_deref(),
                    None
                )
                && self.offline.is_none()
                && self.bots.is_none()
                && self.archived_chat.is_none()
                && self.selected_launch().is_none()
                && !self.restoring_selection()
                && self.notice.is_none()
                && self.current() == Some(pane)
                && self.views.len() == 1
                && matches!(self.layout().and_then(|l| l.active()), Some(Tree::Leaf(id)) if id == &pane.id)
                && self.frame_unobscured(window, cx),
            "Expected one visible local image tab on the verified worktree."
        );
        Ok(())
    }
}

impl RegisteredFile {
    pub(super) fn select(&self, nav: &Navigation, machine: &str, id: Uuid) -> Result<Destination> {
        let tab = FileTab::local(nav, machine, worktree_pane(nav, id)?)?;
        let target = if Kind::media(tab.name) == Some(Kind::Image) {
            let owner = image_checkout(
                nav,
                machine,
                tab.workspace,
                tab.checkout,
                Path::new(tab.name),
            )?;
            ensure!(
                tab.pane.id.eq_ignore_ascii_case(&id.to_string())
                    && !tab.workspace.id.trim().is_empty()
                    && !tab.workspace.project_id.trim().is_empty()
                    && !tab.checkout.id.trim().is_empty()
                    && !owner.id.trim().is_empty()
                    && !tab.name.contains(char::is_control),
                "Invalid local image pane identity."
            );
            self.verify_target(tab.pane, tab.workspace, Some(owner))?;
            tab.destination()
        } else {
            let text = tab.text_destination(nav, machine)?;
            self.verify_target(tab.pane, tab.workspace, None)?;
            text
        };
        Ok(target)
    }
}

impl Frame {
    pub(crate) fn verify_registered_image(&self, nav: &Navigation, machine: &str) -> Result<()> {
        let id = self.file.context("Missing registered file identity.")?;
        self.registered_file.select(nav, machine, id)?;
        Ok(())
    }
}

pub(super) fn file_destination(nav: &Navigation, machine: &str, id: Uuid) -> Result<Destination> {
    RegisteredFile::default().select(nav, machine, id)
}

pub(super) fn text_file_destination(
    nav: &Navigation,
    machine: &str,
    id: Uuid,
) -> Result<Destination> {
    FileTab::local(nav, machine, worktree_pane(nav, id)?)?.text_destination(nav, machine)
}

struct FileTab<'a> {
    pane: &'a Pane,
    workspace: &'a Workspace,
    checkout: &'a Checkout,
    name: &'a str,
}

impl<'a> FileTab<'a> {
    fn local(nav: &'a Navigation, machine: &str, pane: &'a Pane) -> Result<Self> {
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
        let workspace = active_workspace(nav, machine, &pane.workspace_id)?;
        let checkout = pane
            .checkout_id
            .as_deref()
            .and_then(|id| local_checkout(nav, workspace, id))
            .context("The file needs a unique, active checkout.")?;
        let name = pane.resource_id.as_deref().context("Missing file path.")?;
        Ok(Self {
            pane,
            workspace,
            checkout,
            name,
        })
    }

    fn destination(&self) -> Destination {
        Destination {
            workspace: self.workspace.id.clone(),
            pane: self.pane.id.clone(),
        }
    }

    fn text_destination(&self, nav: &Navigation, machine: &str) -> Result<Destination> {
        ensure!(Kind::media(self.name).is_none(), "Expected a text file.");
        let path = Path::new(self.name);
        let declared = Path::new(&self.checkout.path);
        let root = if path.starts_with(declared) {
            declared
        } else {
            Path::new(&main_checkout(nav, machine, self.workspace)?.path)
        };
        ensure!(
            root.is_absolute()
                && root.parent().is_some()
                && !path.components().any(|p| p == Component::ParentDir)
                && path.starts_with(root)
                && root.canonicalize()? == root
                && path.canonicalize()? == path
                && regular_file_size(path)? <= 128 * 1024,
            "Expected a text file inside the local checkout."
        );
        Ok(self.destination())
    }
}

pub(super) fn image_checkout<'a>(
    nav: &'a Navigation,
    machine: &str,
    ws: &Workspace,
    declared: &'a Checkout,
    path: &Path,
) -> Result<&'a Checkout> {
    let inherited = ws.default_checkout_id.as_deref() == Some(&declared.id)
        && ws.root_directory.as_deref() == Some(&declared.path);
    let direct = path.starts_with(&declared.path);
    let owner = if inherited {
        main_checkout(nav, machine, ws)
            .ok()
            .filter(|main| {
                path.starts_with(&main.path)
                    && (!direct || Path::new(&main.path).starts_with(&declared.path))
            })
            .unwrap_or(declared)
    } else {
        declared
    };
    let root = Path::new(&owner.path);
    ensure!(
        path.starts_with(root)
            && !nav.checkouts.iter().any(|other| {
                other.id != owner.id
                    && other.server_id.as_deref() == Some(machine)
                    && other.retired_at.is_none()
                    && Path::new(&other.path).starts_with(root)
                    && path.starts_with(&other.path)
            }),
        "Expected one checkout to own this image."
    );
    Ok(owner)
}

fn main_checkout<'a>(nav: &'a Navigation, machine: &str, ws: &Workspace) -> Result<&'a Checkout> {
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
        .and_then(|id| local_checkout(nav, ws, id))
        .filter(|checkout| main.cwd.as_deref() == Some(checkout.path.as_str()))
        .context("The chat checkout is unavailable.")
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

fn regular_file_size(path: &Path) -> Result<u64> {
    use std::os::unix::fs::MetadataExt;
    let meta = path.symlink_metadata()?;
    ensure!(
        meta.is_file() && meta.nlink() == 1,
        "Expected a regular file with one link."
    );
    Ok(meta.len())
}
