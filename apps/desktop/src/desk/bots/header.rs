use super::Desk;
use crate::{controls::tool, desk::commands::Command, layout::Tree};
use gpui::{AnyElement, Context, KeyDownEvent, Role, Window, prelude::*};
use gpui_kit_assets::IconName;

impl Desk {
    pub(in crate::desk) fn hides_bot_title(&self) -> bool {
        self.bots.is_some()
            && !self.archived()
            && self.presented_agent().is_none()
            && self
                .main_pane()
                .is_some_and(|primary| self.current().is_some_and(|p| p.id == primary.id))
    }

    pub(in crate::desk) fn bot_header(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        if self.docked_sidebar()
            || !self.hides_bot_title()
            || self.thread(cx).is_some()
            || !matches!(self.layout()?.active(), Some(Tree::Leaf(_)))
        {
            return None;
        }
        let session = self.main_pane()?.session_id()?;
        let header = self.bot_sidebar.update(cx, |sidebar, cx| {
            sidebar.conversation_header(&self.machine.id, session, cx)
        })?;
        let bot = self
            .bot_sidebar
            .read(cx)
            .session_destination(Some(&self.machine.id), session)?;
        if bot.is_archived || self.offline.is_some() {
            return Some(header.into_any_element());
        }
        let title = format!("Edit {}", bot.name);
        let session = session.to_owned();
        Some(
            header
                .id("bot-conversation-header")
                .map(desktop_ui::titlebar_control)
                .role(Role::Button)
                .aria_label(title)
                .cursor_pointer()
                .on_click(cx.listener(move |desk, _, w, cx| {
                    if !desk.modal_open()
                        && desk.visible
                        && desk.hides_bot_title()
                        && desk.main_pane().and_then(|p| p.session_id()) == Some(&session)
                        && desk.offline.is_none()
                    {
                        desk.bot_sidebar
                            .update(cx, |sidebar, cx| sidebar.edit_selected(w, cx));
                    }
                }))
                .into_any_element(),
        )
    }

    pub(in crate::desk) fn bot_page_button(&self, cx: &Context<Self>) -> Option<AnyElement> {
        self.bots.as_ref()?;
        if self.thread(cx).is_some() {
            return None;
        }
        let agent = self.presented_agent().cloned();
        let (label, icon) = if agent.is_some() {
            ("Back to conversation", IconName::ChevronLeft)
        } else if !self.docked_sidebar()
            && (self.workspace().is_some()
                || self.bot_sidebar.read(cx).destinations().next().is_some())
        {
            ("New Bot", IconName::MessageSquarePlus)
        } else {
            return None;
        };
        Some(
            tool("bot-page-navigation", label, icon, cx)
                .map(desktop_ui::titlebar_control)
                .on_click(cx.listener(move |desk, _, w, cx| {
                    if !desk.can_use_sidebar(cx)
                        || desk.panels.drawer.is_some()
                        || desk.bots.is_none()
                        || desk.thread(cx).is_some()
                        || desk.presented_agent() != agent.as_ref()
                    {
                        return;
                    }
                    if agent.is_some() {
                        desk.close_agent_page(w, cx);
                    } else {
                        desk.perform(Command::NewBot, w, cx);
                    }
                }))
                .into_any_element(),
        )
    }

    pub(in crate::desk) fn agent_key(
        &mut self,
        event: &KeyDownEvent,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if event.keystroke.key == "escape"
            && event.keystroke.modifiers == Default::default()
            && self.visible
            && !self.modal_open()
            && self.context_menu.is_none()
            && self.panels.drawer.is_none()
            && self
                .current()
                .is_some_and(|pane| self.bot_pages.pane(&pane.id).is_some())
            && self.close_agent_page(w, cx)
        {
            cx.stop_propagation();
            w.prevent_default();
        }
    }
}
