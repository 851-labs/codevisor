#[cfg(all(
    debug_assertions,
    feature = "ui-frames",
    any(target_os = "macos", target_os = "linux")
))]
mod frame;

use super::{Desk, Overlay, Pane, workspace::is_primary};
use crate::overlay::alert;
use desktop_core::{Client, ConnectionId, navigation::Session, segment};
use desktop_ui::{column, row, run_in};
use gpui::{Context, Entity, EventEmitter, Focusable, Window, prelude::*, px};
use gpui_component::{
    ActiveTheme,
    input::{Input, InputEvent, InputState},
};
use serde_json::{Value, json};

const WORKSPACE_TITLE: &str = "Rename Workspace";
const REOPEN_RENAME: &str = "This workspace changed. Reopen Rename to see its current name.";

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

    fn overlay(dialog: Entity<Self>) -> Overlay {
        Overlay::alert(dialog, 136.)
    }

    fn submit(&self, cx: &mut Context<Self>) {
        let value = self.input.read(cx).value();
        if let Some(name) = changed_name(&self.original, &value) {
            cx.emit(Decision::Save(name.to_owned()));
        }
    }
}

impl Render for Rename {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let input = self.input.read(cx);
        let enabled = changed_name(&self.original, &input.value()).is_some();
        let focused = input.focus_handle(cx).is_focused(window);
        let action = if enabled {
            alert::Action::Default
        } else {
            alert::Action::Disabled
        };
        column()
            .size_full()
            .px(px(alert::INSET))
            .pt(px(19.))
            .pb(px(alert::INSET))
            .gap(px(12.))
            .child(alert::title(self.title))
            .child(
                row()
                    .h(px(alert::HEIGHT))
                    .px(px(11.))
                    .flex_none()
                    .rounded(px(9.))
                    .bg(cx.theme().background)
                    .border_2()
                    .border_color(if focused {
                        cx.theme().primary
                    } else {
                        cx.theme().border
                    })
                    .child(
                        Input::new(&self.input)
                            .aria_label("Name")
                            .appearance(false)
                            .h(px(24.))
                            .p_0()
                            .text_size(px(13.)),
                    ),
            )
            .child(
                alert::actions()
                    .child(
                        alert::button("cancel", "Cancel", alert::Action::Cancel, cx)
                            .on_click(cx.listener(|_, _, _, cx| cx.emit(Decision::Cancel))),
                    )
                    .child(
                        alert::button("save", self.submit_label, action, cx)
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
        if host.client.is_runner() {
            host.runner_project()?;
            let session =
                super::runner::chat(&host.nav, &host.machine.id, &pane.workspace_id, &pane.id)?;
            return Some((host.client.clone(), session.clone()));
        }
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
        let runner = client
            .is_runner()
            .then(|| (host.machine.clone(), session.clone()));
        let title = session.title;
        self.name_dialog(
            "Rename Chat",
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
                let name = name.to_owned();
                let runner = runner.clone();
                run_in(
                    window,
                    cx,
                    async move {
                        if let Some((machine, expected)) = runner {
                            return super::runner::rename(&client, &machine, &expected, &name)
                                .await;
                        }
                        let path = format!("/v1/sessions/{}", segment(&session.id));
                        let body = json!({"title":name,"titleIntent":"rename"});
                        client.patch::<Value>(&path, &body).await.map(|_| ())
                    },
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
        let Some(edit) = self
            .sidebar_desk(owner, cx)
            .and_then(|host| host.editable_workspace(id, cx))
        else {
            return;
        };
        if self.notice.as_deref() == Some(REOPEN_RENAME) {
            self.notice = None;
        }
        let title = edit.workspace.name.clone();
        self.name_dialog(
            WORKSPACE_TITLE,
            "Rename",
            title,
            window,
            cx,
            move |this, name, window, cx| {
                let Some(host) = this
                    .sidebar_desk(owner, cx)
                    .filter(|host| edit.matches(host, cx))
                else {
                    this.notice = Some(REOPEN_RENAME.into());
                    cx.notify();
                    return;
                };
                let body = json!({"name": name, "hasCustomName": true});
                let client = host.client.clone();
                let path = format!("/v1/workspaces/{}", segment(&edit.workspace.id));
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
        self.overlay = Some(Rename::overlay(dialog));
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rename_preserves_internal_spaces_and_rejects_empty_or_unchanged_names() {
        assert_eq!(changed_name("old", "  "), None);
        assert_eq!(changed_name("old", " old "), None);
        assert_eq!(changed_name("old", " 🦀  notes \n"), Some("🦀  notes"));
    }
}
