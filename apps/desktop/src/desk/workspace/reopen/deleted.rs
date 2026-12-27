use super::{App, ClosedPane, Desk, Layout, Navigation, Pane, Target, Workspace, mounted};
use crate::desk::{
    reconcile::supported,
    workspace::{Checkout, Content, closing::can_close},
};

#[cfg(test)]
mod tests;

pub(super) struct File {
    project: String,
    created_at: String,
    checkout: Checkout,
    cursor: u64,
}

impl ClosedPane {
    pub(in crate::desk::workspace) fn deleted_file(
        desk: &Desk,
        original: &Pane,
        cx: &App,
    ) -> Option<(Pane, Self)> {
        let ws = desk.tab_workspace(&original.workspace_id)?;
        let layout = desk.state.layouts.get(&ws.id)?;
        if desk.opening_tabs.reserved(&original.id) {
            return None;
        }
        let Content::File(_, view) = desk.views.get(&original.id)? else {
            return None;
        };
        let editor = view.read(cx);
        let closed = Self::record_deleted_file(&desk.nav, ws, layout, original)?;
        let root = &closed.deleted_file.as_ref()?.checkout.root;
        if !editor.in_directory(root) || !editor.deleted(closed.pane.resource_id.as_deref()?, cx) {
            return None;
        }
        Some((closed.pane.clone(), closed))
    }

    pub(in crate::desk::workspace) fn accepts_file_close(&self, desk: &Desk) -> bool {
        let Some(file) = &self.deleted_file else {
            return true;
        };
        desk.tab_workspace(&self.pane.workspace_id)
            .is_some_and(|ws| file.accepts_close(&self.pane, ws, &desk.nav))
    }

    fn record_deleted_file(
        nav: &Navigation,
        ws: &Workspace,
        layout: &Layout,
        original: &Pane,
    ) -> Option<Self> {
        let pane = current_file(nav, ws, original)?;
        let has_survivor =
            mounted(ws, layout, nav).any(|other| other.id != pane.id && supported(other));
        if !has_survivor {
            return None;
        }

        let checkout = Checkout::at(nav, ws, Some(pane))?;
        let mut closed = Self::record(pane, layout)?;
        closed.deleted_file = Some(Box::new(File {
            project: ws.project_id.clone(),
            created_at: ws.created_at.clone(),
            checkout,
            cursor: nav.event_cursor,
        }));
        Some(closed)
    }
}

impl File {
    pub(super) fn matches(&self, saved: &Pane, ws: &Workspace, nav: &Navigation) -> bool {
        ws.project_id == self.project
            && ws.created_at == self.created_at
            && Checkout::at(nav, ws, Some(saved)).as_ref() == Some(&self.checkout)
    }

    fn accepts_close(&self, saved: &Pane, ws: &Workspace, nav: &Navigation) -> bool {
        if !self.matches(saved, ws, nav) {
            return false;
        }
        if nav.pane(&saved.id).is_none() {
            return nav.event_cursor > self.cursor;
        }
        current_file(nav, ws, saved).is_some()
    }

    pub(super) fn target(
        &self,
        saved: &Pane,
        ws: &Workspace,
        layout: &Layout,
        nav: &Navigation,
    ) -> Option<Target> {
        if !self.matches(saved, ws, nav) {
            return None;
        }
        let conflicts = nav.panes_for(&ws.id).any(|pane| {
            pane.resource_kind == saved.resource_kind && pane.resource_id == saved.resource_id
        });
        if !conflicts {
            return Some(Target::Create);
        }
        mounted(ws, layout, nav)
            .find(|pane| self.same_document(saved, pane, &ws.server_id))
            .map(|pane| Target::Select(pane.id.clone()))
    }

    pub(super) fn same_document(&self, saved: &Pane, pane: &Pane, host: &str) -> bool {
        is_document(pane)
            && pane.resource_id == saved.resource_id
            && pane
                .resource_server_id
                .as_deref()
                .is_none_or(|id| id == host)
            && (pane.checkout_id == saved.checkout_id || pane.checkout_id == self.checkout.id)
    }
}

fn current_file<'a>(nav: &'a Navigation, ws: &Workspace, original: &Pane) -> Option<&'a Pane> {
    let mut candidates = nav
        .panes
        .iter()
        .filter(|p| p.id.eq_ignore_ascii_case(&original.id));
    let pane = candidates.next()?;
    (candidates.next().is_none()
        && pane.revision >= original.revision
        && is_document(pane)
        && can_close(ws, original, pane))
    .then_some(pane)
}

fn is_document(pane: &Pane) -> bool {
    pane.provider_id == "codevisor"
        && matches!(pane.pane_type.as_str(), "file" | "markdown")
        && pane.resource_kind.as_deref() == Some("file")
        && pane
            .resource_id
            .as_deref()
            .is_some_and(|path| !path.is_empty() && !path.ends_with(['/', '\\']))
}
