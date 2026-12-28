use super::{Desk, Pane, commands::Command};
use crate::layout::Direction;
use desktop_core::{
    ConnectionId,
    navigation::{Attention, Session},
};
use gpui::{
    Anchor, Context, FontWeight, IntoElement, ParentElement, Styled, WeakEntity, Window, px,
};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
    menu::{DropdownMenu, PopupMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName;

#[derive(Clone)]
pub(super) struct Menu(pub(super) WeakEntity<Desk>);

pub(super) fn mark_action(session: &Session, runner: bool) -> Option<Attention> {
    let unread = session.unread_count > 0 || session.has_unread_error;
    if runner && !unread {
        return None;
    }
    Some(Attention {
        unread,
        sequence: session.latest_attention_sequence?,
    })
}

impl Menu {
    pub fn new(cx: &Context<Desk>) -> Self {
        Self(cx.weak_entity())
    }

    pub(super) fn cover_browser(&self, cx: &mut Context<PopupMenu>) {
        let menu = cx.entity();
        let id = menu.entity_id();
        let _ = self.0.update(cx, |desk, cx| {
            desk.context_menu = Some(id);
            cx.notify();
        });
        let owner = self.0.clone();
        let clear = move |cx: &mut gpui::App| {
            let _ = owner.update(cx, |desk, cx| {
                if desk.context_menu == Some(id) {
                    desk.context_menu = None;
                    cx.notify();
                }
            });
        };
        let dismiss = clear.clone();
        cx.subscribe(&menu, move |_, _, _: &gpui::DismissEvent, cx| dismiss(cx))
            .detach();
        cx.on_release(move |_, cx| clear(cx)).detach();
    }

    pub(super) fn item(
        &self,
        label: impl Into<gpui::SharedString>,
        action: impl Fn(&mut Desk, &mut Window, &mut Context<Desk>) + 'static,
    ) -> PopupMenuItem {
        self.bind(PopupMenuItem::new(label), action)
    }

    pub(super) fn bind(
        &self,
        item: PopupMenuItem,
        action: impl Fn(&mut Desk, &mut Window, &mut Context<Desk>) + 'static,
    ) -> PopupMenuItem {
        let owner = self.0.clone();
        item.on_click(move |_, window, cx| {
            let _ = owner.update(cx, |desk, cx| action(desk, window, cx));
        })
    }

    pub fn mark(
        &self,
        connection: ConnectionId,
        session: String,
        attention: Attention,
    ) -> PopupMenuItem {
        let (label, icon) = if attention.unread {
            ("Mark as Read", IconName::MailOpen)
        } else {
            ("Mark as Unread", IconName::Mail)
        };
        self.item(label, move |desk, _, cx| {
            desk.mark(connection, &session, attention, cx)
        })
        .icon(icon)
    }

    pub(super) fn chat_rename(
        &self,
        desk: &Desk,
        pane: &Pane,
        cx: &gpui::App,
    ) -> Option<PopupMenuItem> {
        if !desk.can_rename_chat(pane, cx) {
            return None;
        }
        let id = pane.id.clone();
        Some(
            self.item("Rename Chat…", move |desk, w, cx| {
                desk.rename_chat(&id, w, cx)
            })
            .icon(IconName::Pencil),
        )
    }

    pub(super) fn pane_mark(
        &self,
        desk: &Desk,
        pane: &Pane,
        cx: &gpui::App,
    ) -> Option<PopupMenuItem> {
        let (client, session) = desk.chat_owner(pane, cx)?;
        let attention = mark_action(&session, client.is_runner())?;
        Some(self.mark(client.connection_id(), session.id, attention))
    }

    fn pane(&self, id: &str, mut menu: PopupMenu, cx: &mut Context<PopupMenu>) -> PopupMenu {
        let Some(owner) = self.0.upgrade() else {
            return menu;
        };
        self.cover_browser(cx);
        let desk = owner.read(cx);
        let Some(pane) = desk.nav.pane(id) else {
            return menu;
        };
        let Some(layout) = desk.layout() else {
            return menu;
        };
        let floating = layout.is_floating(id);
        let fixed = desk.client.is_runner() && pane.session_id().is_some();
        let protected = fixed || desk.main_pane().is_some_and(|chat| chat.id == id);
        let action = |label: &'static str, command| {
            let id = id.to_owned();
            self.item(label, move |desk, window, cx| {
                let Some(layout) = desk.layout() else {
                    return;
                };
                if !layout.active().is_some_and(|tree| tree.contains(&id))
                    || layout.is_floating(&id) != floating
                    || desk.modal_open()
                    || desk.archived()
                {
                    return;
                }
                desk.select_pane(&id, window, cx);
                if desk.current().is_some_and(|p| p.id == id) && desk.menu_state(cx).allows(command)
                {
                    desk.perform(command, window, cx);
                }
            })
        };
        if floating && !fixed {
            menu = menu
                .item(action("Return to Workspace", Command::Dock).icon(IconName::PanelsTopLeft));
        } else if !floating {
            let can_split =
                !desk.archived() && !desk.showing_bot_page() && layout.can_split_pane(id);
            for (label, direction) in [
                ("Split Right", Direction::Right),
                ("Split Left", Direction::Left),
                ("Split Down", Direction::Down),
                ("Split Up", Direction::Up),
            ] {
                menu = menu.item(action(label, Command::Split(direction)).disabled(!can_split));
            }
            if !protected && layout.can_float(id) {
                menu = menu.separator().item(action("Float", Command::Float));
                if desk.bots.is_none() {
                    menu = menu.item(action("Move Split to Tab", Command::DetachSplit));
                }
            }
        }
        if let Some(item) = self.chat_rename(desk, pane, cx) {
            menu = menu.item(item);
        }
        if let Some(item) = self.pane_mark(desk, pane, cx) {
            menu = menu.item(item);
        }
        if protected {
            return menu;
        }
        menu.separator()
            .item(action("Close", Command::Close).icon(IconName::X).danger())
    }
}

impl Desk {
    pub(super) fn pane_actions(&self, id: &str, cx: &Context<Self>) -> impl IntoElement + use<> {
        let owner = Menu::new(cx);
        let target = id.to_owned();
        let floating = self.layout().is_some_and(|layout| layout.is_floating(id));
        let label = if floating {
            "Floating pane actions"
        } else {
            "Pane actions"
        };
        Button::new(format!("pane-actions-{id}"))
            .ghost()
            .xsmall()
            .w(px(24.))
            .h(px(22.))
            .p_0()
            .accessibility_label(label)
            .child(
                desktop_ui::system_icon("ellipsis", IconName::Ellipsis, 16)
                    .points(13)
                    .weight(FontWeight::SEMIBOLD)
                    .color(cx.theme().muted_foreground),
            )
            .tooltip(label)
            .dropdown_menu_with_anchor(Anchor::TopRight, move |menu, _, cx| {
                owner.pane(&target, menu, cx)
            })
    }

    fn mark(
        &mut self,
        connection: ConnectionId,
        id: &str,
        attention: Attention,
        cx: &mut Context<Self>,
    ) {
        let Some((client, session)) = self.session_on(connection, id, cx) else {
            return;
        };
        if mark_action(&session, client.is_runner()) != Some(attention) {
            return;
        }
        let id = id.to_owned();
        if let Some(mark) = attention.begin_mark() {
            self.update_manual_unread(connection, &id, mark);
        }
        let saved = id.clone();
        let runner = client.is_runner();
        desktop_ui::run(
            cx,
            async move { attention.toggle(&id, &client).await },
            move |desk, result, cx| {
                if let Some(mark) = attention.finish_mark(result.is_ok()) {
                    desk.update_manual_unread(connection, &saved, mark);
                }
                if let Err(e) = &result {
                    desk.notice = Some(e.to_string());
                    cx.notify();
                }
                if (runner || result.is_err())
                    && let Some(owner) = desk.sidebar_desk(connection, cx)
                {
                    owner.refresh();
                }
            },
        )
        .detach();
    }
}
