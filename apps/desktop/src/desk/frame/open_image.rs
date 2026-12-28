use super::{
    Content, Desk, Destination, Frame, active_workspace,
    file::{image_checkout, local_checkout},
    file_destination, one,
    split::separate_tab,
    worktree_pane,
};
use crate::{
    desk::{ServerState, inspect::FileContext},
    layout::{LocalTab, Tree},
    profile::Preview,
    startup::frame::{ImageTab, OpenImage},
};
use anyhow::{Context as _, Result, ensure};
use desktop_core::navigation::{Checkout, Navigation, Pane};
use desktop_inspector::FilePane;
use gpui::{AppContext as _, Context, Window};
use std::path::{Component, Path, PathBuf};
use uuid::Uuid;

#[cfg(test)]
mod tests;

impl Desk {
    pub(super) fn open_image_frame(
        &mut self,
        spec: &Frame,
        image: &OpenImage,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        let id = spec.file.context("Missing --open-image anchor.")?;
        let tab = prepare(image, &self.nav, &self.machine.id, id)?;
        self.sync_layouts();
        tab.install(&mut self.nav, &mut self.state, &self.machine.id)?;

        let path = tab
            .pane
            .resource_id
            .clone()
            .context("Missing image path.")?;
        let file = cx.new(|cx| {
            FilePane::new(
                self.client.clone(),
                tab.root.clone(),
                path,
                false,
                window,
                cx,
            )
        });
        let content = Content::File(tab.pane.clone(), file);
        content.set_visible(true, cx);
        self.views.insert(tab.pane.id.clone(), content);
        if let Some(panel) = spec.inspector_tab() {
            self.state.inspector_tab = panel;
        }
        self.apply_frame_display(spec, window, cx)
    }

    pub(super) fn image_frame_ready(
        &self,
        spec: &Frame,
        image: &OpenImage,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        let tab = image.selected()?;
        let target = tab.verify(&self.nav, &self.state, &self.machine.id)?;
        self.verify_layout_selection(spec, &target, 1)?;
        if spec.inspector_tab().is_some() {
            ensure!(
                FileContext::Inspector.active(self).is_some_and(|files| {
                    files.root == tab.root && files.id == tab.pane.checkout_id
                }),
                "The Files inspector is outside the image checkout."
            );
        }
        if !self.frame_file_ready(&target, false, window, cx)?
            || (spec.sidebar && self.sections.awaiting_order())
        {
            return Ok(false);
        }
        if spec.inspector_drawer() {
            return Ok(true);
        }
        self.frame_pane_focus(spec, window, cx)
    }
}

fn prepare<'a>(
    image: &'a OpenImage,
    nav: &Navigation,
    machine: &str,
    id: Uuid,
) -> Result<&'a ImageTab> {
    let source = Anchor::resolve(nav, machine, id)?;
    let path = image.path(source.pane)?;
    reject_existing(nav, &path, None)?;
    let tab = LocalTab::new(&source.pane.workspace_id);
    let pane = Pane {
        provider_id: "codevisor".into(),
        pane_type: "file".into(),
        title: image.name().to_owned(),
        resource_kind: Some("file".into()),
        resource_id: Some(path),
        checkout_id: Some(source.checkout.id.clone()),
        ..tab.pane()
    };
    image.select(source.pane, &source.checkout.path, pane)
}

impl ImageTab {
    fn install(&self, nav: &mut Navigation, state: &mut ServerState, machine: &str) -> Result<()> {
        let tab = LocalTab::with_id(&self.pane.workspace_id, self.pane.id.clone());
        let layout = state
            .layouts
            .get_mut(&tab.workspace)
            .context("Missing worktree layout.")?;
        ensure!(
            state.local_tabs.is_empty()
                && state.previews.is_empty()
                && separate_tab(layout, &self.anchor.id)
                && nav.pane(&tab.id).is_none(),
            "--open-image needs an existing file tab in a fresh worktree frame."
        );
        layout
            .add_local(&tab, None, true)
            .map_err(anyhow::Error::msg)?;
        nav.panes.push(self.pane.clone());
        state.previews.insert(
            tab.workspace.clone(),
            Preview {
                pane: self.pane.id.clone(),
                path: self
                    .pane
                    .resource_id
                    .clone()
                    .context("Missing image path.")?,
            },
        );
        state.selected = Some(tab.workspace);
        self.verify(nav, state, machine)?;
        Ok(())
    }

    fn verify(&self, nav: &Navigation, state: &ServerState, machine: &str) -> Result<Destination> {
        let source = Anchor::resolve(nav, machine, Uuid::try_parse(&self.anchor.id)?)?;
        let id = Uuid::try_parse(&self.pane.id)?;
        ensure!(
            source.pane == &self.anchor
                && source.checkout.path == self.root
                && worktree_pane(nav, id)? == &self.pane,
            "The anchor or temporary image tab changed during capture."
        );
        let path = self
            .pane
            .resource_id
            .as_deref()
            .context("Missing image path.")?;
        reject_existing(nav, path, Some(&self.pane.id))?;
        self.verify_files()?;
        let target = file_destination(nav, machine, id)?;
        let layout = state
            .layouts
            .get(&target.workspace)
            .context("Missing image layout.")?;
        ensure!(
            target.workspace == self.anchor.workspace_id
                && target.pane == self.pane.id
                && state.selected.as_ref() == Some(&target.workspace)
                && layout.focus == target.pane
                && state
                    .preview(&target.workspace)
                    .is_some_and(|preview| preview.pane == target.pane && preview.path == path)
                && separate_tab(layout, &self.anchor.id)
                && matches!(layout.active(), Some(Tree::Leaf(id)) if id == &target.pane)
                && layout.cards().next().is_none(),
            "The temporary image must remain selected in a separate file tab."
        );
        Ok(target)
    }
}

struct Anchor<'a> {
    pane: &'a Pane,
    checkout: &'a Checkout,
}

impl<'a> Anchor<'a> {
    fn resolve(nav: &'a Navigation, machine: &str, id: Uuid) -> Result<Self> {
        let pane = worktree_pane(nav, id)?;
        let ws = active_workspace(nav, machine, &pane.workspace_id)?;
        let declared = pane
            .checkout_id
            .as_deref()
            .filter(|id| !id.is_empty() && id.trim() == *id && !id.contains(char::is_control))
            .and_then(|id| local_checkout(nav, ws, id))
            .context("--open-image requires one active local checkout on the file tab.")?;
        let path = pane
            .resource_id
            .as_deref()
            .map(Path::new)
            .context("Missing anchor file.")?;
        let checkout = image_checkout(nav, machine, ws, declared, path)?;
        let root = Path::new(&checkout.path);
        ensure!(
            pane.id.eq_ignore_ascii_case(&id.to_string())
                && !ws.id.trim().is_empty()
                && !ws.project_id.trim().is_empty()
                && nav.directory(ws, Some(pane)) == Some(declared.path.as_str())
                && root.is_absolute()
                && root.parent().is_some()
                && normalized(root).as_os_str() == root.as_os_str()
                && path.starts_with(root)
                && normalized(path).as_os_str() == path.as_os_str()
                && one(nav.checkouts.iter().filter(|row| {
                    row.server_id.as_deref() == Some(machine)
                        && same_location(Path::new(&row.path), root)
                }))
                .is_some(),
            "Expected an unambiguous file in its own local checkout."
        );
        let target = file_destination(nav, machine, id)?;
        ensure!(
            target.pane == pane.id && target.workspace == ws.id,
            "The anchor file moved."
        );
        Ok(Self { pane, checkout })
    }
}

fn reject_existing(nav: &Navigation, path: &str, selected: Option<&str>) -> Result<()> {
    let path = Path::new(path);
    let existing = nav.panes.iter().any(|pane| {
        if selected == Some(pane.id.as_str()) {
            return false;
        }
        let Some(resource) = pane.resource_id.as_deref() else {
            return false;
        };
        let resource = Path::new(resource);
        if resource.is_absolute() {
            return same_location(resource, path);
        }
        if pane.resource_kind.as_deref() != Some("file")
            && !matches!(pane.pane_type.as_str(), "file" | "markdown")
        {
            return false;
        }
        nav.workspace(&pane.workspace_id)
            .and_then(|ws| nav.directory(ws, Some(pane)))
            .is_some_and(|root| same_location(&Path::new(root).join(resource), path))
    });
    ensure!(
        !existing,
        "This image already has a pane. Use --tab file:<pane UUID>."
    );
    Ok(())
}

fn same_location(candidate: &Path, target: &Path) -> bool {
    candidate == target
        || normalized(candidate)
            .as_os_str()
            .eq_ignore_ascii_case(target.as_os_str())
}

fn normalized(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for part in path.components() {
        match part {
            Component::ParentDir => {
                result.pop();
            }
            Component::CurDir => {}
            _ => result.push(part),
        }
    }
    result
}
