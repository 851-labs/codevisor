use super::{ChatPane, ordinary_session_ready};
use anyhow::{Result, ensure};
use desktop_core::Client;
use gpui::{App, Entity, Pixels, Size, Window};
use gpui_component::input::InputState;
use std::cell::Cell;
use uuid::Uuid;

impl ChatPane {
    pub fn prepare_find_frame(
        &self,
        client: &Client,
        session: Uuid,
        viewport: &Cell<Option<Size<Pixels>>>,
        window: &mut Window,
        cx: &mut App,
        prepare: impl FnOnce(&Entity<InputState>, &mut Window, &mut App) -> Result<bool>,
    ) -> Result<bool> {
        ensure!(
            client.is_worktree_preview()
                && !client.is_runner()
                && self.connection_id() == client.connection_id()
                && Uuid::try_parse(self.session_id()).ok() == Some(session),
            "Find requires the selected local chat."
        );
        ensure!(
            self.load_error.is_none(),
            "Could not load the selected chat."
        );
        if !ordinary_session_ready(self.bot, self.detail.as_ref(), client.verified_server_id())?
            || self.refresh_task.is_some()
            || self.loading_model_chip()
        {
            return Ok(false);
        }
        ensure!(
            self.detail
                .as_ref()
                .is_some_and(|detail| detail.belongs_to(self.session_id()))
                && self.menu.picker.is_none()
                && self.pane_focus.is_rendered(window),
            "The chat changed or is obscured."
        );
        self.transcript.update(cx, |pane, cx| {
            pane.prepare_find_frame(client, self.session_id(), viewport, window, cx, prepare)
        })
    }
}
