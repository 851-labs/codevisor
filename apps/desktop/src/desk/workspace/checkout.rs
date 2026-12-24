use desktop_core::navigation::{Navigation, Pane, Workspace};
use desktop_inspector::FilePane;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::desk) struct Checkout {
    pub root: String,
    pub id: Option<String>,
    source_pane: Option<String>,
}

impl Checkout {
    pub fn workspace(nav: &Navigation, ws: &Workspace) -> Option<Self> {
        let root = ws
            .root_directory
            .as_deref()
            .filter(|path| !path.is_empty())
            .or_else(|| nav.directory(ws, None))?;
        Self::resolve(nav, ws, ws.default_checkout_id.as_deref(), root, None)
    }

    pub fn at(nav: &Navigation, ws: &Workspace, pane: Option<&Pane>) -> Option<Self> {
        let Some(pane) = pane else {
            return Self::workspace(nav, ws);
        };
        if pane.workspace_id != ws.id
            || pane
                .resource_server_id
                .as_deref()
                .is_some_and(|owner| owner != ws.server_id)
        {
            return None;
        }
        let root = nav.directory(ws, Some(pane))?;
        Self::resolve(
            nav,
            ws,
            pane.checkout_id
                .as_deref()
                .or(ws.default_checkout_id.as_deref()),
            root,
            Some(&pane.id),
        )
    }

    fn resolve(
        nav: &Navigation,
        ws: &Workspace,
        id: Option<&str>,
        root: &str,
        source: Option<&str>,
    ) -> Option<Self> {
        if ws.is_archived || root.is_empty() {
            return None;
        }
        if let Some(id) = id {
            if id.is_empty() {
                return None;
            }
            let mut candidates = nav
                .checkouts
                .iter()
                .filter(|item| item.id.eq_ignore_ascii_case(id));
            if let Some(item) = candidates.next() {
                if candidates.next().is_some()
                    || !item.belongs_to(&ws.server_id, &ws.project_id)
                    || !FilePane::same_path(&item.path, root)
                {
                    return None;
                }
            } else if ws.default_checkout_id.as_deref() != Some(id) {
                return None;
            }
        }
        Some(Self {
            id: id.map(str::to_owned),
            root: root.to_owned(),
            source_pane: source.map(str::to_owned),
        })
    }

    pub fn current(&self, nav: &Navigation, ws: &Workspace) -> bool {
        let latest = match self.source_pane.as_deref() {
            Some(id) => nav.pane(id).and_then(|pane| Self::at(nav, ws, Some(pane))),
            None => Self::workspace(nav, ws),
        };
        latest.as_ref() == Some(self)
    }
}

#[cfg(test)]
mod tests;
