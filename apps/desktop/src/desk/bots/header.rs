use super::Desk;
use crate::{
    controls::{keyboard_button, panel_icon, toolbar_button},
    desk::commands::Command,
    layout::Tree,
};
use desktop_ui::{Activate, row};
use gpui::{AnyElement, Context, KeyDownEvent, Role, Window, prelude::*, px};
use gpui_component::ActiveTheme;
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
                .map(|d| keyboard_button(d, cx))
                .map(desktop_ui::titlebar_control)
                .role(Role::Button)
                .aria_label(title)
                .cursor_pointer()
                .on_activate(cx.listener(move |desk, _, w, cx| {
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

    pub(in crate::desk) fn place_bot_header(
        &self,
        header: AnyElement,
        window: &Window,
        adjacent_button: bool,
        tall: bool,
        cx: &Context<Self>,
    ) -> gpui::Div {
        let mut width = f32::from(window.viewport_size().width);
        if self.docked_sidebar() {
            width -= crate::desk::panels::Side::Sidebar.width(&self.state);
        }
        if self.docked_inspector() {
            width -= self.column_width(crate::desk::panels::Side::Inspector, window);
        }
        let button = desktop_ui::dimensions(cx).panel_button;
        let traffic = if cfg!(target_os = "macos") { 95. } else { 20. };
        let inset = if self.docked_sidebar() {
            12.
        } else {
            traffic + button + 11.
        };
        let leading = if !adjacent_button {
            inset
        } else if tall {
            inset + button / 2. + 6.
        } else {
            inset + button + 8.
        };
        let trailing = 7. + button * 2. + 11. + 8.;
        let (left, space) = header_area(width, leading, trailing);
        row()
            .absolute()
            .top_0()
            .left(px(left))
            .w(px(space))
            .h_full()
            .justify_center()
            .when(space >= 52., |bar| bar.child(header))
    }

    pub(in crate::desk) fn bot_page_button(&self, cx: &Context<Self>) -> Option<AnyElement> {
        self.bots.as_ref()?;
        let thread = self.thread(cx);
        let agent = self.presented_agent().cloned();
        let sidebar = self.bot_sidebar.read(cx);
        let button = if agent.is_some() || thread.is_some() {
            toolbar_button(
                "bot-page-navigation",
                "Back to conversation",
                cx.theme().background,
                cx,
            )
            .child(panel_icon("chevron.backward", IconName::ChevronLeft, cx))
        } else if sidebar.can_create_bot()
            && (self.workspace().is_some() || sidebar.has_conversations())
        {
            toolbar_button("bot-page-navigation", "New Bot", cx.theme().background, cx)
                .when(self.docked_sidebar(), |button| button.ml(px(-5.)))
                .child(
                    row()
                        .pl(px(6.))
                        .pb(px(1.))
                        .child(desktop_icons::new_bot(19.).text_color(cx.theme().foreground)),
                )
        } else {
            return None;
        };
        Some(
            keyboard_button(button, cx)
                .on_activate(cx.listener(move |desk, _, w, cx| {
                    if !desk.can_use_sidebar(cx)
                        || desk.panels.drawer.is_some()
                        || desk.bots.is_none()
                        || desk.thread(cx) != thread
                        || desk.presented_agent() != agent.as_ref()
                    {
                        return;
                    }
                    if let Some(thread) = &thread {
                        thread.update(cx, |chat, cx| chat.close_bot_thread(w, cx));
                    } else if agent.is_some() {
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

fn header_area(width: f32, leading: f32, trailing: f32) -> (f32, f32) {
    let available = (width - leading - trailing).max(0.);
    let title = (width - 2. * leading.max(trailing))
        .clamp(152., 344.)
        .min(available);
    let left = ((width - title) * 0.5).clamp(leading, leading + (available - title));
    (left, title)
}

#[cfg(test)]
mod tests {
    use super::header_area;

    #[test]
    fn conversation_names_stay_centered_until_the_toolbar_needs_space() {
        assert_eq!(header_area(1280., 190., 102.), (468., 344.));
        assert_eq!(header_area(620., 169., 102.), (169., 282.));
        assert_eq!(header_area(620., 190., 102.), (190., 240.));
        assert_eq!(header_area(420., 190., 102.), (190., 128.));
        assert_eq!(header_area(420., 141., 102.), (141., 152.));
        assert_eq!(header_area(252., 190., 102.), (190., 0.));
    }
}
