use super::{Checkout, Content, Desk, Pane, Tab};
use crate::desk::documents::PreviewTarget;
use desktop_inspector::{FilePane, ReviewChanged, WorkspaceChange};
use gpui::{App, Context, Entity, Window};
use serde_json::json;

#[derive(Default, serde::Deserialize)]
struct Target {
    path: Option<String>,
    mode: Option<String>,
}

impl Target {
    fn read(metadata: Option<&str>) -> Self {
        metadata
            .and_then(|value| serde_json::from_str(value).ok())
            .unwrap_or_default()
    }

    fn in_checkout(mut self, root: &str) -> Self {
        self.path = self
            .path
            .filter(|path| !path.is_empty())
            .map(|path| FilePane::resolve_path(root, &path))
            .filter(|path| !FilePane::same_path(path, root));
        self
    }

    fn scope(&self) -> &str {
        self.mode.as_deref().unwrap_or(if self.path.is_some() {
            "uncommitted"
        } else {
            "branch"
        })
    }

    fn title(&self, root: &str) -> Option<String> {
        let path = self
            .path
            .as_deref()
            .filter(|path| !path.is_empty() && !FilePane::same_path(path, root))?;
        Some(format!("Changes · {}", FilePane::file_name(path)))
    }
}

impl Tab {
    pub(in crate::desk) fn review_path(metadata: Option<&str>) -> Option<String> {
        Target::read(metadata).path
    }

    pub(super) fn same_review(&self, pane: &Pane, root: &str) -> bool {
        let current = Target::read(pane.metadata.as_deref()).in_checkout(root);
        let expected = Target::read(self.metadata.as_deref()).in_checkout(root);
        if expected.mode.is_some() && current.scope() != expected.scope() {
            return false;
        }
        match (current.path, expected.path) {
            (None, None) => true,
            (Some(a), Some(b)) => FilePane::same_path(&a, &b),
            _ => false,
        }
    }

    fn changes(checkout: Option<&str>, target: Option<&str>) -> Self {
        let mut tab = Self::new("review", "Changes").checkout(checkout);
        let mut meta = json!({"schemaVersion":1,"mode":"uncommitted"});
        if let Some(path) = target {
            meta["path"] = json!(path);
        }
        tab.metadata = Some(meta.to_string());
        tab
    }
}

impl Desk {
    pub(in crate::desk) fn open_workspace_change(
        &mut self,
        checkout: Checkout,
        change: &WorkspaceChange,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.visible || self.offline.is_some() || self.modal_open() {
            return;
        }
        match change {
            WorkspaceChange::Review => self.open_review(checkout, None, window, cx),
            WorkspaceChange::Diff(_) => {
                if let Some(path) = change.path(&checkout.root) {
                    self.open_review(checkout, Some(path), window, cx);
                }
            }
            WorkspaceChange::Edit(_) => {
                if let Some(path) = change.path(&checkout.root) {
                    self.open_checkout_document(checkout, &path, window, cx);
                }
            }
        }
    }

    pub(in crate::desk) fn open_review(
        &mut self,
        checkout: Checkout,
        target: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(ws) = self
            .workspace()
            .filter(|ws| checkout.current(&self.nav, ws))
        else {
            return;
        };
        if self.bots.is_some() {
            self.preview_document(
                checkout.root,
                PreviewTarget::Diff(target.unwrap_or_default()),
                window,
                cx,
            );
            return;
        }
        let tab = Tab::changes(checkout.id.as_deref(), target.as_deref());
        let found = self
            .nav
            .panes_for(&ws.id)
            .filter(|p| p.pane_type == "review" && p.resource_server_id.is_none())
            .find(|pane| {
                let mut effective = (*pane).clone();
                self.capture_review(&mut effective, cx);
                tab.matches_file(&effective, &checkout.root)
            })
            .cloned();
        if let Some(pane) = found {
            self.reveal_pane(&pane, None, window, cx);
        } else {
            self.create(tab, None, window, cx);
        }
    }

    pub(super) fn capture_review(&self, pane: &mut Pane, cx: &App) {
        if pane.pane_type == "review"
            && let Some(content @ Content::File(open, file)) = self.views.get(&pane.id)
            && content.matches(pane)
            && open.revision >= pane.revision
            && let Some(latest) = file.read(cx).review_metadata(cx)
        {
            pane.metadata = Some(latest);
        }
    }

    pub(in crate::desk) fn watch_review(
        &mut self,
        pane: &Pane,
        view: &Entity<FilePane>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let id = pane.id.clone();
        let root = self
            .nav
            .workspace(&pane.workspace_id)
            .and_then(|ws| self.nav.directory(ws, Some(pane)))
            .unwrap_or_default()
            .to_owned();
        if let Some(title) = Target::read(pane.metadata.as_deref()).title(&root) {
            self.live_titles.insert(id.clone(), title);
        }
        cx.subscribe_in(
            view,
            window,
            move |desk, view, event: &ReviewChanged, window, cx| {
                let Some(pane) = desk.nav.pane(&id) else {
                    return;
                };
                let Some(content @ Content::File(_, current)) = desk.views.get(&id) else {
                    return;
                };
                if current != view || !content.matches(pane) || pane.pane_type != "review" {
                    return;
                }
                if desk.client.is_runner() && pane.metadata.as_deref() != Some(&event.metadata) {
                    let original = pane.clone();
                    let Some(updated) = desk.write_runner_review(&original, &event.metadata) else {
                        return;
                    };
                    if let Some(Content::File(open, _)) = desk.views.get_mut(&id) {
                        *open = updated;
                    }
                    desk.save(cx);
                }
                let title = Target::read(Some(&event.metadata))
                    .title(&root)
                    .unwrap_or_default();
                desk.live_title(&id, title, window, cx);
            },
        )
        .detach();
    }
}

#[cfg(test)]
mod tests;
