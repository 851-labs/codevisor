use super::{Action, Desk, Row};
use desktop_core::navigation::Workspace;
use gpui::{App, Context, Window};

pub(in crate::desk) struct WorkspacePin {
    row: Row,
    pub was_pinned: bool,
}

impl WorkspacePin {
    pub fn active(desk: &Desk, workspace: &Workspace, cx: &App) -> Option<Self> {
        if workspace.is_archived || desk.bots.is_some() {
            return None;
        }
        let row = Row::new(desk.client.connection_id(), workspace, None);
        let was_pinned = Self::current(&row, desk, cx)?;
        Some(Self { row, was_pinned })
    }

    #[cfg(test)]
    pub fn sample(was_pinned: bool) -> Self {
        let connection = desktop_core::Client::new("http://127.0.0.1", None)
            .unwrap()
            .connection_id();
        let workspace = serde_json::from_value(serde_json::json!({
            "id":"ws","serverId":"s","projectId":"p","name":"Prawn","handle":"prawn",
            "isArchived":false,"createdAt":"first"
        }))
        .unwrap();
        Self {
            row: Row::new(connection, &workspace, None),
            was_pinned,
        }
    }

    pub fn membership(&self, desk: &Desk, cx: &App) -> Option<bool> {
        Self::current(&self.row, desk, cx)
    }

    fn current(row: &Row, desk: &Desk, cx: &App) -> Option<bool> {
        let owner = row.owner(desk, cx)?;
        let id = &row.at.workspace;
        (owner.state.selected.as_ref() == Some(id)
            && owner.bots.is_none()
            && owner.listing(cx).tree.can_pin(&owner.machine.id, id))
        .then(|| owner.state.pinned.contains(id))
    }

    pub fn activate(&self, desk: &mut Desk, window: &mut Window, cx: &mut Context<Desk>) {
        if desk.state.selected.as_ref() == Some(&self.row.at.workspace) && desk.bots.is_none() {
            self.row.perform(
                Action::Pin {
                    was_pinned: self.was_pinned,
                },
                desk,
                window,
                cx,
            );
        }
    }
}
