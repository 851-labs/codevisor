use super::{InputState, Navigation, TranscriptPane};
use crate::bot_thread::Page;
use anyhow::{Context as _, Result, ensure};
use desktop_core::Client;
use gpui::{App, Context, Entity, Pixels, Size, Window};
use std::cell::Cell;

impl TranscriptPane {
    pub fn prepare_find_frame(
        &mut self,
        client: &Client,
        session: &str,
        viewport: &Cell<Option<Size<Pixels>>>,
        window: &mut Window,
        cx: &mut Context<Self>,
        prepare: impl FnOnce(&Entity<InputState>, &mut Window, &mut App) -> Result<bool>,
    ) -> Result<bool> {
        ensure!(
            self.client.is_worktree_preview()
                && self.client.verified_server_id().is_some()
                && self.client.connection_id() == client.connection_id()
                && self.session_id == session
                && self.host.as_ref().is_some_and(|host| !host.bot)
                && self.conversation.is_none()
                && self.subagent.is_none()
                && matches!(self.bot_thread, Page::Conversation),
            "Expected the selected worktree chat transcript."
        );
        ensure!(
            self.connection.is_none() && self.errors.is_empty(),
            "Could not load the selected chat history."
        );
        if !self.has_snapshot() || !self.pending.is_empty() {
            return Ok(false);
        }
        ensure!(
            self.history
                .turns
                .iter()
                .all(|turn| turn.item.session_id.eq_ignore_ascii_case(session))
                && self.media.viewer.is_none()
                && !self.media.menu_open()
                && self.find_focused(window, cx),
            "Find is unavailable in the selected chat."
        );
        if !self.focus.is_rendered(window) || !prepare(&self.search.input, window, cx)? {
            return Ok(false);
        }
        Ok(self.find_results_visible(viewport, window, cx)? && self.visible_syntax_ready(cx))
    }

    fn find_results_visible(
        &mut self,
        previous: &Cell<Option<Size<Pixels>>>,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        let viewport = self
            .list
            .viewport_bounds()
            .intersect(&window.visual_viewport_bounds());
        if viewport.is_empty()
            || self.list.item_count() != self.rows.len()
            || self.search.task.is_some()
            || self.search.dirty_from.is_some()
        {
            return Ok(false);
        }
        let results = &self.search.results;
        ensure!(
            results.matches_query(&self.search.input.read(cx).value()),
            "The chat search did not finish for the current input."
        );
        let Some(hit) = results.current() else {
            return Ok(results.count == 0 && matches!(self.search.navigation, Navigation::Idle));
        };
        let index = hit
            .locate(&self.rows)
            .context("The chat match disappeared.")?;
        let resized = previous
            .replace(Some(viewport.size))
            .is_some_and(|size| size != viewport.size);
        let visible = self
            .list
            .bounds_for_item(index)
            .is_some_and(|row| viewport.intersects(&row));
        if resized || !visible {
            if matches!(self.search.navigation, Navigation::Idle) {
                self.search.navigation = Navigation::Reveal;
                self.search.generation += 1;
            }
            self.reveal_hit(cx);
            return Ok(false);
        }
        Ok(matches!(self.search.navigation, Navigation::Idle)
            && self
                .documents
                .get(&hit.id, cx)
                .is_some_and(|doc| !doc.is_parsing() && viewport.intersects(&doc.bounds())))
    }
}
