use super::Desk;
use crate::{desk::blank::Blank, launch::Launcher};
use desktop_browser::BrowserPane;
use desktop_chat::ChatPane;
use desktop_core::navigation::Pane;
use desktop_inspector::FilePane;
use desktop_terminal::TerminalPane;
use gpui::{App, Entity, IntoElement, Window};

pub(in crate::desk) enum Content {
    Blank(Entity<Blank>),
    Chat(String, Entity<ChatPane>),
    DormantChat(String, desktop_core::ConnectionId),
    Subagent(
        crate::layout::Subagent,
        desktop_core::ConnectionId,
        Entity<desktop_transcript::TranscriptPane>,
    ),
    File(Pane, Entity<FilePane>),
    Browser(Pane, Entity<BrowserPane>),
    #[cfg(feature = "screen")]
    Screen(String, Entity<desktop_screen::ScreenPane>),
    New(Entity<Launcher>),
    Terminal(String, Entity<TerminalPane>),
}

impl Content {
    pub(in crate::desk) fn matches(&self, pane: &Pane) -> bool {
        match self {
            #[cfg(feature = "screen")]
            Self::Screen(kind, _) => kind == &pane.pane_type && pane.provider_id == "codevisor",
            Self::File(p, _) => {
                p.workspace_id == pane.workspace_id
                    && p.provider_id == pane.provider_id
                    && p.resource_server_id == pane.resource_server_id
                    && p.resource_kind == pane.resource_kind
                    && p.resource_id == pane.resource_id
                    && p.checkout_id == pane.checkout_id
                    && p.created_at == pane.created_at
                    && (pane.pane_type == "review" || p.metadata == pane.metadata)
                    && p.pane_type == pane.pane_type
            }
            Self::Browser(p, _) => {
                p.workspace_id == pane.workspace_id
                    && p.provider_id == pane.provider_id
                    && p.resource_server_id == pane.resource_server_id
                    && p.resource_kind == pane.resource_kind
                    && (p.provider_id != "plugin-app" || p.metadata == pane.metadata)
                    && p.pane_type == pane.pane_type
                    && p.resource_id == pane.resource_id
            }
            Self::Blank(_) => crate::layout::LocalTab::is_blank(pane),
            Self::Chat(id, _) | Self::DormantChat(id, _) => pane.session_id() == Some(id),
            Self::Subagent(agent, _, _) => {
                crate::layout::LocalTab::is_subagent(pane)
                    && pane.resource_id.as_deref() == Some(agent.tool_call_id.as_str())
                    && pane.resource_server_id == agent.server
            }
            Self::New(_) => pane.pane_type == "chat" && pane.session_id().is_none(),
            Self::Terminal(key, _) => {
                pane.pane_type == "terminal" && pane.resource_id.as_ref().unwrap_or(&pane.id) == key
            }
        }
    }

    pub(in crate::desk) fn set_visible(&self, visible: bool, cx: &mut App) {
        match self {
            Self::Chat(_, view) => view.update(cx, |chat, cx| chat.set_visible(visible, cx)),
            Self::File(_, view) => view.update(cx, |file, cx| file.set_visible(visible, cx)),
            Self::Terminal(_, term) => term.update(cx, |term, cx| term.set_visible(visible, cx)),
            #[cfg(feature = "screen")]
            Self::Screen(_, view) => view.update(cx, |pane, cx| pane.set_visible(visible, cx)),
            _ => {}
        }
    }

    pub(super) fn element(&self) -> gpui::AnyElement {
        match self {
            Self::Chat(_, view) => view.clone().into_any_element(),
            Self::DormantChat(..) => gpui::Empty.into_any_element(),
            Self::Subagent(_, _, view) => view.clone().into_any_element(),
            #[cfg(feature = "screen")]
            Self::Screen(_, v) => v.clone().into_any_element(),
            Self::File(_, v) => v.clone().into_any_element(),
            Self::Browser(_, v) => v.clone().into_any_element(),
            Self::New(view) => view.clone().into_any_element(),
            Self::Blank(view) => view.clone().into_any_element(),
            Self::Terminal(_, view) => view.clone().into_any_element(),
        }
    }

    pub(super) fn focus(&self, window: &mut Window, cx: &mut App) {
        match self {
            Self::Chat(_, view) => view.update(cx, |view, cx| view.focus(window, cx)),
            Self::Subagent(..) | Self::DormantChat(..) => {}
            #[cfg(feature = "screen")]
            Self::Screen(_, v) => gpui::Focusable::focus_handle(v.read(cx), cx).focus(window, cx),
            Self::File(_, view) => view.update(cx, |view, cx| view.focus(window, cx)),
            Self::Browser(_, v) => v.update(cx, |v, cx| v.focus(window, cx)),
            Self::Blank(view) => view.update(cx, |view, cx| view.focus(window, cx)),
            Self::New(view) => view.update(cx, |view, cx| view.focus(window, cx)),
            Self::Terminal(_, view) => view.update(cx, |view, cx| view.focus(window, cx)),
        }
    }
}

impl Desk {
    pub(super) fn leaf_content(&self, id: &str, cx: &gpui::Context<Self>) -> gpui::AnyElement {
        use desktop_ui::{column, muted};
        use gpui::prelude::*;
        self.views
            .get(id)
            .map(Content::element)
            .or_else(|| self.chat_recovery(id, cx))
            .unwrap_or_else(|| {
                let kind = self.nav.pane(id).map_or("Workspace", |p| &p.title);
                column()
                    .items_center()
                    .justify_center()
                    .size_full()
                    .child(muted(format!("{kind} is unavailable on this machine."), cx))
                    .into_any_element()
            })
    }

    pub(in crate::desk) fn needs_view(&self, id: &str) -> bool {
        matches!(self.views.get(id), None | Some(Content::DormantChat(..)))
    }
}
