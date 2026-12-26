use super::Shell;
use crate::{
    desk::{Command, application_palette, menu::State},
    overlay::Overlay,
    picker::{Palette, PaletteScope, Pick},
};
use gpui::{Context, Window, prelude::*};
use gpui_component::WindowExt;

impl Shell {
    pub(super) fn connection_commands_available(
        &self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        self.current.is_none()
            && self.guide.pane.is_none()
            && !self.resetting
            && !self.showing_account
            && !crate::confirm::active(cx)
            && !window.has_active_prompt()
            && !window.has_active_dialog(cx)
            && !window.has_active_sheet(cx)
    }

    pub(super) fn toggle_connection_palette(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(picker) = self
            .connection_overlay
            .as_ref()
            .and_then(Overlay::palette_picker)
        {
            picker.update(cx, |_, cx| cx.emit(Pick::Cancel));
            return;
        }
        if self.choosing_project() || !self.connection_commands_available(window, cx) {
            return;
        }
        let focus = window.focused(cx);
        let debug = self.metrics.is_some();
        let projects = self.local_project_index(cx).is_some();
        let state = State::shell_window(true, debug, projects);
        let developer = self
            .profile
            .read(cx)
            .preferences
            .settings
            .offline_developer_mode;
        let (sections, resolve) =
            application_palette(projects, developer.then(|| state.debug_title()), cx);
        let picker = cx.new(|cx| Palette::new(sections, PaletteScope::Application, window, cx));
        cx.subscribe_in(
            &picker,
            window,
            move |this, picker, event: &Pick, window, cx| {
                if this
                    .connection_overlay
                    .as_ref()
                    .and_then(Overlay::palette_picker)
                    != Some(picker)
                {
                    return;
                }
                this.connection_overlay = None;
                cx.notify();
                if !this.connection_commands_available(window, cx) {
                    return;
                }
                if let Some(previous) = focus.as_ref().filter(|handle| handle.is_rendered(window)) {
                    previous.focus(window, cx);
                } else {
                    this.restore_focus(window, cx);
                }
                if let Some(command) = resolve(event) {
                    if command == Command::ToggleDebug
                        && (debug != this.metrics.is_some()
                            || !this
                                .profile
                                .read(cx)
                                .preferences
                                .settings
                                .offline_developer_mode)
                    {
                        return;
                    }
                    this.app_command(&command, window, cx);
                }
            },
        )
        .detach();
        self.connection_overlay = Some(Overlay::palette(picker, cx));
        cx.notify();
    }
}
