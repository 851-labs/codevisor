use super::{Desk, Inspector, Workspace};
use desktop_core::{Client, navigation::Navigation};
use desktop_inspector::{DesktopAction, DesktopEvent, InspectorDisclosure, LightboxOpen};
use gpui::{Context, Entity, Window};

fn main_chat<'a>(
    nav: &'a Navigation,
    workspace: &'a Workspace,
) -> Option<(Option<&'a str>, &'a str)> {
    let main = workspace.main_session_id.as_deref()?;
    let pane = nav
        .panes_for(&workspace.id)
        .find(|pane| super::super::workspace::is_primary(workspace, pane));
    Some((pane.and_then(|p| p.resource_server_id.as_deref()), main))
}

impl Desk {
    pub(super) fn task_source(&self, workspace: &Workspace) -> Option<(Client, String)> {
        if let Some(agent) = self
            .presented_agent()
            .filter(|p| p.workspace_id == workspace.id)
        {
            return Some((
                self.session_client(agent.resource_server_id.as_deref())?,
                agent.session_id()?.into(),
            ));
        }
        let (server, session) = main_chat(&self.nav, workspace)?;
        Some((self.session_client(server)?, session.to_owned()))
    }

    pub(in crate::desk) fn inspector_activity(&self, cx: &mut Context<Self>) {
        if self.visible
            && let Some(details) = &self.inspector
        {
            details.view.update(cx, |inspector, cx| {
                inspector.workspace_changed(self.client.connection_id(), &details.workspace, cx)
            });
        }
    }

    pub(super) fn release_inspector(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(details) = self.inspector.take()
            && details.lightbox
        {
            details
                .view
                .update(cx, |inspector, cx| inspector.dismiss_lightbox(w, cx));
        }
    }

    pub(super) fn watch_inspector(
        &mut self,
        view: &Entity<Inspector>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        cx.subscribe(view, |desk, origin, event: &InspectorDisclosure, cx| {
            if desk
                .inspector
                .as_ref()
                .is_some_and(|current| current.view == origin)
            {
                desk.state.inspector_collapsed.clone_from(&event.0);
                desk.save(cx);
            }
        })
        .detach();
        cx.subscribe(view, |desk, origin, event: &LightboxOpen, cx| {
            if let Some(current) = desk
                .inspector
                .as_mut()
                .filter(|current| current.view == origin)
            {
                current.lightbox = event.0;
                cx.notify();
            }
        })
        .detach();
        cx.subscribe_in(view, w, |desk, origin, event: &DesktopEvent, w, cx| {
            if !desk.visible
                || desk.modal_open()
                || desk.offline.is_some()
                || !desk
                    .inspector
                    .as_ref()
                    .is_some_and(|current| &current.view == origin)
                || !desk.client.is_remote()
                || desk.client.connection_id() != event.connection
                || desk.machine.id != event.machine_id
                || desk.machine.machine_id.as_ref() != Some(&event.instance_id)
            {
                return;
            }
            match event.action {
                DesktopAction::Open => desk.open_desktop(w, cx),
                DesktopAction::Setup => desk.desktop_setup(w, cx),
            }
        })
        .detach();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use desktop_core::navigation::Pane;
    use serde_json::json;

    #[test]
    fn a_secondary_chat_or_same_id_from_another_machine_cannot_redirect_workspace_tasks() {
        let ws: Workspace = serde_json::from_value(json!({
            "id":"home","projectId":"project","name":"Desk","serverId":"owner",
            "mainSessionId":"session","handle":"chat","createdAt":"2026","isArchived":false
        }))
        .unwrap();
        let mut nav = Navigation::default();
        for (id, session, server) in [
            ("remote", "session", Some("peer")),
            ("second", "other", None),
            ("main", "session", None),
        ] {
            let pane:Pane=serde_json::from_value(json!({
                "id":id,"title":"Chat","workspaceId":"home","resourceKind":"session","resourceId":session,
                "resourceServerId":server,"providerId":"codevisor","paneType":"chat","revision":1,"createdAt":""
            })).unwrap();
            nav.panes.push(pane);
        }
        assert_eq!(main_chat(&nav, &ws), Some((None, "session")));
    }
}
