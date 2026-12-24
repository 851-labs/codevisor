use crate::ChatPane;
use desktop_core::navigation::Machine;
use desktop_screen::{ComputerPreview, ComputerPreviewEvent};
use gpui::{Context, Entity, Window};

impl ChatPane {
    pub fn configure_computer_preview(
        &mut self,
        machine: &Machine,
        local_machine: Option<&str>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<Entity<ComputerPreview>> {
        if let Some(existing) = &self.previews.computer_view {
            if existing.read(cx).matches_machine(machine, local_machine) {
                return None;
            }
            existing.update(cx, |preview, cx| preview.set_visible(false, cx));
            self.previews.computer_view = None;
            self.set_computer_preview_visible(false, window, cx);
        }

        let view = ComputerPreview::for_chat(
            &self.api.client,
            machine,
            local_machine,
            &self.session_id,
            cx,
        )?;
        view.update(cx, |preview, cx| preview.set_desktop_available(true, cx));
        cx.subscribe_in(&view, window, |chat, view, event, window, cx| {
            if chat.previews.computer_view.as_ref() == Some(view)
                && let ComputerPreviewEvent::Ready(ready) = event
            {
                chat.set_computer_preview_visible(*ready, window, cx);
            }
        })
        .detach();
        self.previews.computer_view = Some(view.clone());
        self.update_computer_preview(cx);
        Some(view)
    }

    pub(super) fn update_computer_preview(&self, cx: &mut Context<Self>) {
        if let Some(view) = &self.previews.computer_view {
            let running = self.running();
            view.update(cx, |preview, cx| {
                preview.set_turn_running(running, cx);
                preview.set_visible(
                    self.bot.writable()
                        && self.previews.hidden_since.is_none()
                        && !self.previews.thread,
                    cx,
                );
            });
        }
    }
}
