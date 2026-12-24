use super::{Desk, Overlay, Pane, workspace::is_primary};
use crate::controls::pill;
use desktop_core::{
    Client, ConnectionId,
    navigation::{Navigation, Session, Workspace},
    segment,
};
use desktop_ui::{column, row, run_in};
use gpui::{Context, Entity, EventEmitter, Window, prelude::*};
use gpui_component::input::{Input, InputEvent, InputState};
use serde_json::{Value, json};

struct Rename {
    title: &'static str,
    submit_label: &'static str,
    original: String,
    input: Entity<InputState>,
}

enum Decision {
    Save(String),
    Cancel,
}

impl EventEmitter<Decision> for Rename {}

fn changed_name<'a>(original: &str, input: &'a str) -> Option<&'a str> {
    let name = input.trim();
    (!name.is_empty() && name != original).then_some(name)
}

impl Rename {
    fn new(
        title: &'static str,
        submit_label: &'static str,
        original: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let input = cx.new(|cx| InputState::new(window, cx).default_value(original.clone()));
        input.update(cx, |field, cx| {
            field.focus(window, cx);
            field.select_all(window, cx);
        });
        cx.subscribe(&input, |this, _, event: &InputEvent, cx| match event {
            InputEvent::PressEnter { .. } => this.submit(cx),
            InputEvent::Change => cx.notify(),
            _ => {}
        })
        .detach();
        Self {
            title,
            submit_label,
            original,
            input,
        }
    }

    fn submit(&self, cx: &mut Context<Self>) {
        let value = self.input.read(cx).value();
        if let Some(name) = changed_name(&self.original, &value) {
            cx.emit(Decision::Save(name.to_owned()));
        }
    }
}

impl Render for Rename {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let enabled = changed_name(&self.original, &self.input.read(cx).value()).is_some();
        column()
            .p_4()
            .gap_3()
            .child(self.title)
            .child(Input::new(&self.input))
            .child(
                row()
                    .justify_end()
                    .gap_2()
                    .child(
                        pill("cancel", "Cancel", cx)
                            .child("Cancel")
                            .on_click(cx.listener(|_, _, _, cx| cx.emit(Decision::Cancel))),
                    )
                    .child(
                        pill("save", self.submit_label, cx)
                            .child(self.submit_label)
                            .when(!enabled, |button| button.opacity(0.45).cursor_default())
                            .when(enabled, |button| {
                                button.on_click(cx.listener(|this, _, _, cx| this.submit(cx)))
                            }),
                    ),
            )
    }
}

impl Desk {
    pub(super) fn can_rename_chat(&self, pane: &Pane, cx: &gpui::App) -> bool {
        self.rename_target(self, pane, cx).is_some()
    }

    fn rename_target(&self, host: &Desk, pane: &Pane, cx: &gpui::App) -> Option<(Client, Session)> {
        let ws = host.nav.workspace(&pane.workspace_id)?;
        if host.offline.is_some()
            || ws.server_id != host.machine.id
            || ws.is_archived
            || is_primary(ws, pane)
        {
            return None;
        }
        let id = pane.session_id()?;
        let owner = host.session_client(pane.resource_server_id.as_deref())?;
        self.session_on(owner.connection_id(), id, cx)
            .filter(|(client, session)| !client.is_runner() && !session.is_archived)
    }

    pub(super) fn rename_chat(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.rename_chat_on(self.client.connection_id(), id, window, cx);
    }

    pub(super) fn rename_chat_on(
        &mut self,
        owner: ConnectionId,
        id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(host) = self
            .sidebar_desk(owner, cx)
            .filter(|host| host.offline.is_none())
        else {
            return;
        };
        let Some(pane) = host.nav.pane(id).cloned() else {
            return;
        };
        let Some((client, session)) = self.rename_target(host, &pane, cx) else {
            return;
        };
        let connection = client.connection_id();
        let title = session.title;
        self.name_dialog(
            "Rename chat",
            "Rename",
            title.clone(),
            window,
            cx,
            move |desk, name, window, cx| {
                let current = desk.sidebar_desk(owner, cx).and_then(|host| {
                    let current = host.nav.pane(&pane.id)?;
                    if current.workspace_id != pane.workspace_id
                        || current.created_at != pane.created_at
                        || current.session_id() != pane.session_id()
                        || current.resource_server_id != pane.resource_server_id
                    {
                        return None;
                    }
                    desk.rename_target(host, current, cx)
                });
                let Some((client, session)) = current.filter(|(client, chat)| {
                    client.connection_id() == connection && chat.title == title
                }) else {
                    desk.notice =
                        Some("This chat changed. Reopen Rename to see the current title.".into());
                    cx.notify();
                    return;
                };
                let path = format!("/v1/sessions/{}", segment(&session.id));
                let body = json!({"title":name,"titleIntent":"rename"});
                run_in(
                    window,
                    cx,
                    async move { client.patch::<Value>(&path, &body).await },
                    move |desk, result, _, cx| match result {
                        Ok(_) if connection == desk.client.connection_id() => desk.refresh(),
                        Ok(_) => {
                            if let Some(peer) = desk.peer(connection) {
                                peer.read(cx).refresh();
                            }
                        }
                        Err(error) => desk.notice = Some(error.to_string()),
                    },
                )
                .detach();
            },
        );
    }

    pub(super) fn rename_workspace(
        &mut self,
        id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.rename_workspace_on(self.client.connection_id(), id, window, cx);
    }

    pub(super) fn rename_workspace_on(
        &mut self,
        owner: ConnectionId,
        id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(workspace) = self
            .sidebar_desk(owner, cx)
            .filter(|host| host.offline.is_none() && !host.client.is_runner())
            .and_then(|host| rename_workspace(&host.nav, &host.machine.id, id))
            .cloned()
        else {
            return;
        };
        let title = workspace.name.clone();
        self.name_dialog(
            "Rename workspace",
            "Rename",
            title,
            window,
            cx,
            move |this, name, window, cx| {
                let Some(host) = this.sidebar_desk(owner, cx).filter(|host| {
                    host.offline.is_none()
                        && !host.client.is_runner()
                        && rename_workspace(&host.nav, &host.machine.id, &workspace.id)
                            .is_some_and(|ws| same_workspace(&workspace, ws))
                }) else {
                    this.notice = Some(
                        "This workspace changed. Reopen Rename to see its current name.".into(),
                    );
                    cx.notify();
                    return;
                };
                let body = json!({"name": name, "hasCustomName": true});
                let client = host.client.clone();
                let path = format!("/v1/workspaces/{}", segment(&workspace.id));
                run_in(
                    window,
                    cx,
                    async move { client.patch::<Value>(&path, &body).await },
                    move |this, result, _, cx| match result {
                        Ok(_) => {
                            if let Some(host) = this.sidebar_desk(owner, cx) {
                                host.refresh();
                            }
                        }
                        Err(error) => this.notice = Some(error.to_string()),
                    },
                )
                .detach();
            },
        );
    }
    pub(super) fn name_dialog(
        &mut self,
        title: &'static str,
        submit_label: &'static str,
        original: String,
        window: &mut Window,
        cx: &mut Context<Self>,
        on_save: impl Fn(&mut Self, &str, &mut Window, &mut Context<Self>) + 'static,
    ) {
        let dialog = cx.new(|cx| Rename::new(title, submit_label, original, window, cx));
        cx.subscribe_in(
            &dialog,
            window,
            move |this, _, decision: &Decision, window, cx| {
                this.dismiss(window, cx);
                if let Decision::Save(name) = decision {
                    on_save(this, name, window, cx);
                }
            },
        )
        .detach();
        self.overlay = Some(Overlay::new(dialog, 380., 152.));
        cx.notify();
    }
}

fn rename_workspace<'a>(nav: &'a Navigation, machine: &str, id: &str) -> Option<&'a Workspace> {
    nav.workspace(id).filter(|ws| {
        ws.server_id == machine
            && !nav
                .project(&ws.project_id)
                .is_some_and(|project| project.is_bot)
    })
}

fn same_workspace(original: &Workspace, current: &Workspace) -> bool {
    original.id == current.id
        && original.server_id == current.server_id
        && original.created_at == current.created_at
        && original.name == current.name
        && original.project_id == current.project_id
        && original.is_archived == current.is_archived
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn workspace_rename_rejects_a_project_change_bot_conversion_or_replacement() {
        let mut nav = Navigation::default();
        nav.projects.push(
            serde_json::from_value(json!({
                "id":"p", "name":"project", "locations":[], "isBot":false
            }))
            .unwrap(),
        );
        nav.workspaces.push(
            serde_json::from_value(json!({
                "id":"w", "projectId":"p", "serverId":"mac","handle":"w",
                "isArchived":false,"createdAt":"initial","name":"Workspace"
            }))
            .unwrap(),
        );
        let before = rename_workspace(&nav, "mac", "w").unwrap().clone();
        assert!(rename_workspace(&nav, "linux", "w").is_none());
        nav.projects[0].is_bot = true;
        assert!(rename_workspace(&nav, "mac", "w").is_none());
        nav.workspaces[0].project_id = "other".into();
        assert!(!same_workspace(&before, &nav.workspaces[0]));
        nav.workspaces[0].project_id = "p".into();
        nav.workspaces[0].created_at = "replacement".into();
        assert!(!same_workspace(&before, &nav.workspaces[0]));
    }

    #[test]
    fn rename_preserves_internal_spaces_and_rejects_empty_or_unchanged_names() {
        assert_eq!(changed_name("old", "  "), None);
        assert_eq!(changed_name("old", " old "), None);
        assert_eq!(changed_name("old", " 🦀  notes \n"), Some("🦀  notes"));
    }
}
