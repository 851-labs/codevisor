use super::{ClosedPane, Desk, Pane, Workspace, available};
use crate::drafts::side_storage;
use gpui::App;

#[derive(PartialEq, Eq)]
pub(super) struct Reservation {
    session: String,
    project: String,
}

pub(super) fn placeholder(pane: &Pane) -> bool {
    pane.provider_id == "codevisor"
        && pane.pane_type == "chat"
        && pane.resource_id.is_none()
        && pane.resource_kind.is_none()
}

fn eligible(pane: &Pane, workspace: &Workspace, host: &str) -> bool {
    placeholder(pane)
        && pane.workspace_id == workspace.id
        && available(workspace, host)
        && pane
            .resource_server_id
            .as_deref()
            .is_none_or(|id| id == host)
}

impl Reservation {
    pub(super) fn capture(desk: &Desk, pane: &Pane, cx: &App) -> Option<Self> {
        let ws = desk.nav.workspace(&pane.workspace_id)?;
        if desk.client.is_runner() || !eligible(pane, ws, &desk.machine.id) {
            return None;
        }
        let storage = side_storage(&desk.owner, &ws.id);
        let draft = desk
            .profile
            .read(cx)
            .drafts
            .launcher(&storage, Some(&pane.id))?;
        Some(Self {
            session: draft.unsent_reservation()?.to_owned(),
            project: ws.project_id.clone(),
        })
    }
}

impl ClosedPane {
    pub(in crate::desk::workspace) fn promoted_during_close(
        &self,
        ws: &Workspace,
        current: &Pane,
        host: &str,
    ) -> bool {
        let Some(saved) = &self.reservation else {
            return false;
        };
        if !eligible(&self.pane, ws, host)
            || ws.project_id != saved.project
            || current
                .resource_server_id
                .as_deref()
                .is_some_and(|id| id != host)
        {
            return false;
        }
        let mut promoted = self.pane.clone();
        promoted.resource_id = Some(saved.session.clone());
        promoted.resource_kind = Some("session".into());
        promoted
            .resource_server_id
            .clone_from(&current.resource_server_id);
        super::super::closing::can_close(ws, &promoted, current)
    }

    pub(super) fn prepare_reservation(&mut self, desk: &Desk, cx: &App) -> Option<()> {
        let Some(saved) = &self.reservation else {
            return Some(());
        };
        let ws = desk.workspace()?;
        if self.chat_connection != Some(desk.client.connection_id())
            || self.pane.workspace_id != ws.id
            || desk.nav.pane(&self.pane.id).is_some()
            || desk.nav.project(&ws.project_id).is_some_and(|p| p.is_bot)
        {
            return None;
        }
        if &Reservation::capture(desk, &self.pane, cx)? != saved {
            return None;
        }
        if desk.nav.session(&saved.session).is_some() {
            self.pane.resource_id = Some(saved.session.clone());
            self.pane.resource_kind = Some("session".into());
            crate::drafts::local_session(&desk.nav, &desk.machine.id, &self.pane, ws)?;
            self.reservation = None;
        }
        Some(())
    }

    pub(super) fn move_reservation(&mut self, desk: &Desk, id: &str, cx: &App) -> bool {
        let Some(saved) = &mut self.reservation else {
            return true;
        };
        let drafts = &desk.profile.read(cx).drafts;
        let storage = side_storage(&desk.owner, &self.pane.workspace_id);
        let Some(next) = drafts.reassign_side(&storage, &self.pane.id, id, &saved.session) else {
            return false;
        };
        saved.session = next;
        self.pane.id = id.to_owned();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_unbound_local_workspace_chats_can_get_a_fresh_reservation() {
        let mut pane: Pane = serde_json::from_value(json!({
            "id":"old","workspaceId":"w","providerId":"codevisor","paneType":"chat",
            "title":"Side Chat","createdAt":"","revision":1
        }))
        .unwrap();
        let mut ws: Workspace = serde_json::from_value(json!({
            "id":"w","projectId":"p","name":"test","serverId":"host","isArchived":false,
            "handle":"test","createdAt":""
        }))
        .unwrap();
        assert!(eligible(&pane, &ws, "host"));
        assert!(!eligible(&pane, &ws, "other"));
        let mut layout = crate::layout::Layout::default();
        layout.reconcile([pane.id.as_str()]);
        let mut saved = ClosedPane::record(&pane, &layout).unwrap();
        saved.reservation = Some(Reservation {
            session: "expected".into(),
            project: ws.project_id.clone(),
        });
        let mut promoted = pane.clone();
        promoted.resource_kind = Some("session".into());
        promoted.resource_id = Some("expected".into());
        assert!(saved.promoted_during_close(&ws, &promoted, "host"));
        promoted.resource_server_id = Some("other".into());
        assert!(!saved.promoted_during_close(&ws, &promoted, "host"));
        promoted.resource_server_id = Some("host".into());
        assert!(saved.promoted_during_close(&ws, &promoted, "host"));
        promoted.created_at = "new".into();
        assert!(!saved.promoted_during_close(&ws, &promoted, "host"));
        promoted.created_at.clear();
        promoted.resource_id = Some("other".into());
        assert!(!saved.promoted_during_close(&ws, &promoted, "host"));
        pane.resource_server_id = Some("guest".into());
        assert!(!eligible(&pane, &ws, "host"));
        pane.resource_server_id = Some("host".into());
        assert!(eligible(&pane, &ws, "host"));
        pane.resource_kind = Some("session".into());
        assert!(!eligible(&pane, &ws, "host"));
        pane.resource_kind = None;
        ws.is_archived = true;
        assert!(!eligible(&pane, &ws, "host"));
    }
}
