use super::{Agent, AgentHost, Agents, InspectorEvent, Target};
use desktop_core::{Client, navigation::Attention, segment};
use desktop_ui::run;
use gpui::{Context, WeakEntity, Window, prelude::*};
use gpui_component::{
    WindowExt,
    dialog::DialogButtonProps,
    input::{Input, InputState},
    menu::{PopupMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName as I;
use serde_json::{Value, json};
use std::{cell::Cell, rc::Rc};

#[derive(Clone, Copy)]
enum Action {
    Rename,
    Archive,
    Toggle(Attention),
}

enum Change {
    Rename(String),
    Archive,
    Toggle(Attention),
}

impl Agent {
    pub(super) fn menu<T: AgentHost>(
        &self,
        mut menu: PopupMenu,
        owner: &WeakEntity<T>,
        busy: bool,
        window: &mut Window,
        cx: &mut Context<PopupMenu>,
    ) -> PopupMenu {
        let item = |title: &'static str, action: Action| {
            let owner = owner.clone();
            let agent = self.clone();
            PopupMenuItem::new(title)
                .disabled(busy)
                .on_click(move |_, window, cx| {
                    let _ = owner.update(cx, |this, cx| agent.act(this, action, window, cx));
                })
        };
        if let Some(attention) = self.attention {
            let title = if attention.unread {
                "Mark as Read"
            } else {
                "Mark as Unread"
            };
            menu = menu.item(item(title, Action::Toggle(attention)));
            if self.route.target != Target::Unmanaged {
                menu = menu.separator();
            }
        }
        if self.route.target == Target::Unmanaged {
            return menu;
        }
        if !busy && matches!(self.route.target, Target::Workspace(_)) {
            menu = super::AgentWorkspace::append(&self.route, owner, menu, window, cx);
        }
        let menu = menu.item(item("Rename", Action::Rename).icon(I::Pencil));
        if matches!(self.route.target, Target::Chat { can_archive: false }) {
            return menu;
        }
        menu.separator()
            .item(item("Archive", Action::Archive).icon(I::Archive))
    }

    fn act<T: AgentHost>(
        &self,
        host: &mut T,
        action: Action,
        window: &mut Window,
        cx: &mut Context<T>,
    ) {
        let agents = host.agents_mut();
        if agents.pending.is_some() {
            return;
        }
        let Some(current) = agents.current(&self.route) else {
            return;
        };
        match (action, &self.route.target) {
            (Action::Toggle(attention), _) => self.change(host, Change::Toggle(attention), cx),
            (Action::Rename, Target::Workspace(id)) => {
                host.dismiss(cx);
                host.dispatch(&self.route, InspectorEvent::RenameWorkspace(id.clone()), cx)
            }
            (Action::Archive, Target::Workspace(id)) => host.dispatch(
                &self.route,
                InspectorEvent::ArchiveWorkspace(id.clone()),
                cx,
            ),
            (Action::Rename, Target::Chat { .. }) => {
                let current = current.clone();
                host.dismiss(cx);
                rename_prompt(current, window, cx)
            }
            (Action::Archive, Target::Chat { can_archive: true }) => {
                self.change(host, Change::Archive, cx)
            }
            (Action::Archive, Target::Chat { can_archive: false }) | (_, Target::Unmanaged) => {}
        }
    }

    fn change<T: AgentHost>(&self, host: &mut T, change: Change, cx: &mut Context<T>) {
        let agents = host.agents_mut();
        if !agents.allows(self, &change) {
            return;
        }
        let route = self.route.clone();
        let client = route.client.clone();
        let id = route.id.clone();
        agents.pending = Some(route.clone());
        host.set_error(None);
        cx.notify();
        run(
            cx,
            async move { change.apply(&client, &id).await },
            move |this, result, _| {
                let agents = this.agents_mut();
                if agents
                    .pending
                    .as_ref()
                    .is_some_and(|pending| Rc::ptr_eq(pending, &route))
                {
                    agents.pending = None;
                    this.set_error(result.err().map(|error| error.to_string()));
                }
            },
        )
        .detach();
    }
}

impl Agents {
    fn allows(&self, agent: &Agent, change: &Change) -> bool {
        let Some(current) = self.current(&agent.route) else {
            return false;
        };
        if self.pending.is_some() {
            return false;
        }
        match change {
            Change::Rename(_) => {
                matches!(current.route.target, Target::Chat { .. }) && current.title == agent.title
            }
            Change::Archive => matches!(current.route.target, Target::Chat { can_archive: true }),
            Change::Toggle(attention) => current.attention == Some(*attention),
        }
    }
}

impl Change {
    async fn apply(self, client: &Client, id: &str) -> anyhow::Result<()> {
        match self {
            Self::Rename(title) => {
                let path = format!("/v1/sessions/{}", segment(id));
                let body = json!({"title": title, "titleIntent": "rename"});
                client.patch::<Value>(&path, &body).await?;
            }
            Self::Archive => {
                let path = format!("/v1/agents/{}/archive", segment(id));
                client.post::<Value>(&path, &json!({})).await?;
            }
            Self::Toggle(attention) => attention.toggle(id, client).await?,
        }
        Ok(())
    }
}

fn rename_prompt<T: AgentHost>(agent: Agent, window: &mut Window, cx: &mut Context<T>) {
    let input = cx.new(|cx| {
        InputState::new(window, cx)
            .placeholder("Name")
            .default_value(agent.title.clone())
    });
    let first = Cell::new(true);
    let owner = cx.weak_entity();
    window.open_alert_dialog(cx, move |dialog, window, cx| {
        if first.replace(false) {
            input.update(cx, |field, cx| {
                field.focus(window, cx);
                field.select_all(window, cx);
            });
        }
        let field = input.clone();
        let agent = agent.clone();
        let owner = owner.clone();
        dialog
            .centered()
            .title("Rename Agent")
            .confirm()
            .button_props(DialogButtonProps::default().ok_text("Rename"))
            .child(Input::new(&input))
            .on_ok(move |_, _, cx| {
                let value = field.read(cx).value();
                let name = value.trim();
                if name.is_empty() {
                    return false;
                }
                if name != agent.title {
                    let _ = owner.update(cx, |this, cx| {
                        agent.change(this, Change::Rename(name.to_owned()), cx);
                    });
                }
                true
            })
    });
}

#[cfg(test)]
mod tests {
    use super::{Agents, Change};
    use crate::sidebar::agents::{
        Navigation,
        tests::{chat, client},
    };

    #[test]
    fn open_menus_and_prompts_revalidate_attention_title_and_busy_state() {
        let mut fork = chat("fork", "");
        fork.created_by_agent_id = None;
        fork.forked_from_agent_id = Some("root".into());
        fork.forked_from_agent_machine_id = Some("desk".into());
        fork.latest_attention_sequence = Some(8);
        let mut nav = Navigation {
            sessions: vec![chat("root", ""), fork],
            ..Default::default()
        };
        let client = client();
        let load = |nav: &Navigation| Agents::related(("desk", &client, nav), Some("root"));
        let mut agents = load(&nav);
        let agent = agents.children[0].clone();
        let toggle = Change::Toggle(agent.attention.unwrap());
        let rename = Change::Rename("New title".into());
        assert!(agents.allows(&agent, &toggle));
        assert!(agents.allows(&agent, &rename));

        nav.sessions[1].latest_attention_sequence = Some(9);
        agents.replace(load(&nav));
        assert!(!agents.allows(&agent, &toggle));
        assert!(agents.allows(&agent, &rename));
        nav.sessions[1].title = "Renamed elsewhere".into();
        agents.replace(load(&nav));
        assert!(!agents.allows(&agent, &rename));
        assert!(agents.allows(&agent, &Change::Archive));
        agents.pending = Some(agent.route.clone());
        assert!(!agents.allows(&agent, &Change::Archive));
    }
}
