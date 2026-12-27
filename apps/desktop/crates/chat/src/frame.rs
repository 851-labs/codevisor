mod attachment;
#[cfg(debug_assertions)]
mod find;

use crate::{BotState, ChatPane, composer, session::Detail};
use anyhow::{Result, ensure};
use attachment::FrameImage;
use gpui::{Bounds, Context, Entity, EntityId, Focusable, Pixels, Window, px};
use gpui_component::input::{InputContent, TextareaState};
use std::{cell::OnceCell, path::Path};

pub struct FrameDraft<'a> {
    text: &'a str,
    applied: Option<Applied>,
    image: Option<FrameImage<'a>>,
}

struct Applied {
    editor: EntityId,
    bounds: Option<Bounds<Pixels>>,
}

impl<'a> FrameDraft<'a> {
    pub const MAX_IMAGE_BYTES: u64 = 8 * 1024 * 1024;

    pub fn new(text: &'a str) -> Self {
        Self {
            text,
            applied: None,
            image: None,
        }
    }

    pub fn with_image(text: Option<&'a str>, path: &'a Path) -> Self {
        Self {
            image: Some(FrameImage::Selected(path)),
            ..Self::new(text.unwrap_or_default())
        }
    }

    pub fn prepare<T: 'static>(
        &mut self,
        editor: &Entity<TextareaState>,
        window: &mut Window,
        cx: &mut Context<T>,
    ) -> Result<bool> {
        if !editor.focus_handle(cx).is_rendered(window) {
            return Ok(false);
        }
        let input = editor.read(cx);
        ensure!(
            input.is_editable() && !input.is_composing(),
            "The draft composer is not editable."
        );
        if let Some(applied) = &mut self.applied {
            let end = input.text().len();
            ensure!(
                applied.editor == editor.entity_id()
                    && input.value().as_ref() == self.text
                    && input.tokens().is_empty()
                    && input.selected_range() == (end..end),
                "The draft composer changed during rendering."
            );
            let bounds = input
                .text_bounds()
                .filter(|bounds| bounds.size.width > px(0.) && bounds.size.height > px(0.));
            let stable = bounds.is_some() && applied.bounds == bounds;
            applied.bounds = bounds;
            return Ok(stable);
        }

        ensure!(input.value().is_empty(), "The draft composer is occupied.");
        if !self.text.is_empty() {
            let content = InputContent::new(self.text.to_owned());
            composer::set_editor_content(editor, content, false, window, cx);
        }
        self.applied = Some(Applied {
            editor: editor.entity_id(),
            bounds: None,
        });
        cx.notify();
        Ok(false)
    }
}

impl ChatPane {
    #[cfg(debug_assertions)]
    pub fn prepare_tool_result_frame(
        &self,
        item: uuid::Uuid,
        result: &desktop_transcript::FrameToolResult,
        above_bottom: u16,
        window: &Window,
        cx: &mut gpui::App,
    ) -> Result<bool> {
        let client = &self.api.client;
        ensure!(
            client.is_worktree_preview() && !client.is_runner() && self.load_error.is_none(),
            "Could not load the selected worktree chat."
        );
        if !ordinary_session_ready(self.bot, self.detail.as_ref(), client.verified_server_id())?
            || self.refresh_task.is_some()
            || self.loading_model_chip()
            || !self.pane_focus.is_rendered(window)
        {
            return Ok(false);
        }
        ensure!(
            self.detail
                .as_ref()
                .is_some_and(|detail| detail.belongs_to(self.session_id())),
            "The selected chat changed during rendering."
        );
        self.transcript.update(cx, |pane, cx| {
            pane.prepare_tool_result_frame(
                client,
                self.session_id(),
                &item.to_string(),
                result,
                above_bottom,
                cx,
            )
        })
    }

    pub fn prepare_bot_frame(&self, cx: &mut gpui::App) -> Result<bool> {
        self.verify_bot_frame(cx)?;
        ensure!(
            !self.has_open_bot_thread(cx),
            "Expected the selected worktree bot conversation."
        );
        self.prepare_frame(None, false, 0, cx)
    }

    pub fn prepare_bot_thread_frame(
        &self,
        bot: &str,
        thread: uuid::Uuid,
        reader: &OnceCell<EntityId>,
        window: &mut Window,
        cx: &mut gpui::App,
    ) -> Result<bool> {
        if !self.bot_session_ready(window, cx)? {
            return Ok(false);
        }
        self.transcript.update(cx, |pane, cx| {
            pane.prepare_bot_thread_frame(
                &self.session_id,
                bot,
                &thread.to_string(),
                reader,
                window,
                cx,
            )
        })
    }

    pub fn prepare_bot_frame_draft(
        &mut self,
        draft: &mut FrameDraft<'_>,
        directory: &Path,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        if !self.bot_session_ready(window, cx)? {
            return Ok(false);
        }
        ensure!(
            self.capability_error.is_none()
                && self.retention.active()
                && self.outbox.read(cx).active()
                && self.busy.is_none()
                && self.error.is_none()
                && !self.transcript.read(cx).plugin_obscured()
                && self.editor.focus_handle(cx).is_rendered(window),
            "The bot composer is unavailable."
        );
        if !self.composer_ready(cx)? {
            return Ok(false);
        }
        if draft.applied.is_none() {
            ensure!(!self.has_unsent_work(cx), "The bot composer is occupied.");
        }

        let ready = draft.prepare(&self.editor, window, cx)?;
        if let Some(image) = &mut draft.image {
            return Ok(image.prepare(self, directory, cx)? && ready);
        }
        ensure!(self.files.is_empty(), "The bot draft gained an attachment.");
        Ok(ready)
    }

    fn bot_session_ready(&self, window: &Window, cx: &gpui::App) -> Result<bool> {
        self.verify_bot_frame(cx)?;
        ensure!(
            self.load_error.is_none(),
            "Could not load the bot conversation."
        );
        let Some(detail) = &self.detail else {
            return Ok(false);
        };
        ensure!(
            !self.is_side_chat
                && !detail.runner
                && detail.belongs_to(&self.session_id)
                && detail.session.is_archived != Some(true)
                && self.api.client.verified_server_id() == Some(detail.session.server_id.as_str()),
            "Expected the active local bot session."
        );
        Ok(self.refresh_task.is_none() && self.pane_focus.is_rendered(window))
    }

    fn verify_bot_frame(&self, cx: &gpui::App) -> Result<()> {
        ensure!(
            self.api.client.is_worktree_preview()
                && !self.api.client.is_runner()
                && self.bot == BotState::Active
                && self.writable_session(cx),
            "Expected the selected worktree bot conversation."
        );
        Ok(())
    }

    pub fn prepare_frame_draft(
        &self,
        draft: &mut FrameDraft<'_>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        ensure!(
            self.api.client.is_worktree_preview() && !self.api.client.is_runner(),
            "Expected a local worktree preview."
        );
        ensure!(
            self.load_error.is_none() && self.capability_error.is_none(),
            "Could not load the chat composer."
        );
        let server = self.api.client.verified_server_id();
        if !ordinary_session_ready(self.bot, self.detail.as_ref(), server)?
            || !self.composer_ready(cx)?
        {
            return Ok(false);
        }
        draft.prepare(&self.editor, window, cx)
    }

    fn composer_ready(&self, cx: &gpui::App) -> Result<bool> {
        if self.refresh_task.is_some()
            || self.capabilities.is_some()
            || self.skills_task.is_some()
            || !self.transcript.read(cx).has_snapshot()
        {
            return Ok(false);
        }
        ensure!(
            self.can_compose(cx)
                && self.draft.editing_message()
                && !self.editor_locked()
                && !self.showing_approval()
                && self.setup.is_none()
                && self.plugin.is_none(),
            "Expected a chat with an editable composer."
        );
        Ok(true)
    }
}

fn ordinary_session_ready(
    state: BotState,
    detail: Option<&Detail>,
    server: Option<&str>,
) -> Result<bool> {
    match state {
        BotState::Loading => return Ok(false),
        BotState::Ordinary => {}
        BotState::Active | BotState::Archived => anyhow::bail!("Expected an ordinary chat."),
    }
    let Some(detail) = detail else {
        return Ok(false);
    };
    ensure!(
        !detail.runner
            && detail.session.is_archived != Some(true)
            && server == Some(detail.session.server_id.as_str()),
        "The chat is archived or belongs to another machine."
    );
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{App, IntoElement, Render, TestAppContext, div, prelude::*};
    use gpui_component::input::InputEvent;
    use serde_json::json;

    #[test]
    fn drafts_wait_for_session_details_and_refuse_bot_archived_or_foreign_chats() {
        let mut detail: Detail = serde_json::from_value(json!({
            "session":{"id":"chat","serverId":"dev","isArchived":false},
            "promptQueue":[], "eventCursor":2
        }))
        .unwrap();
        let ready = |state, detail| ordinary_session_ready(state, detail, Some("dev"));
        assert!(!ready(BotState::Loading, Some(&detail)).unwrap());
        assert!(!ready(BotState::Ordinary, None).unwrap());
        assert!(ready(BotState::Ordinary, Some(&detail)).unwrap());
        for state in [BotState::Active, BotState::Archived] {
            assert!(ready(state, Some(&detail)).is_err());
        }
        for server in [None, Some("peer")] {
            assert!(ordinary_session_ready(BotState::Ordinary, Some(&detail), server).is_err());
        }
        detail.session.is_archived = Some(true);
        assert!(ordinary_session_ready(BotState::Ordinary, Some(&detail), Some("dev")).is_err());
    }

    struct Field {
        editor: Entity<TextareaState>,
        submitted: bool,
    }

    impl Field {
        fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
            let editor = composer::new_editor(window, cx);
            cx.subscribe(&editor, |field, _, event: &InputEvent, _| {
                if matches!(event, InputEvent::PressEnter { .. }) {
                    field.submitted = true;
                }
            })
            .detach();
            Self {
                editor,
                submitted: false,
            }
        }
    }

    impl Render for Field {
        fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            div().w(px(240.)).child(composer::editor(&self.editor, cx))
        }
    }

    #[test]
    fn multiline_drafts_grow_the_live_editor_with_a_trailing_caret_and_no_submit() {
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let (field, cx) = app.add_window_view(Field::new);
        let editor = field.read_with(cx, |field, _| field.editor.clone());
        let text = "  🐚\n<codevisor-quote role=\"assistant\" message=\"a\">Hi</codevisor-quote>\n";
        let mut draft = FrameDraft::new(text);
        let mut prepare = |window: &mut Window, cx: &mut App| {
            field.update(cx, |field, cx| draft.prepare(&field.editor, window, cx))
        };
        let empty_height = cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            let height = editor.read(cx).text_bounds().unwrap().size.height;
            assert!(!prepare(window, cx).unwrap());
            height
        });
        cx.run_until_parked();
        cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            assert!(!prepare(window, cx).unwrap());
            let input = editor.read(cx);
            assert_eq!(input.value().as_ref(), text);
            assert!(input.tokens().is_empty());
            assert_eq!(input.selected_range(), text.len()..text.len());
            assert!(input.text_bounds().unwrap().size.height > empty_height);
            assert!(!field.read(cx).submitted);
        });
        cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            assert!(prepare(window, cx).unwrap());
            editor.update(cx, |input, cx| input.set_selected_range(0..0, cx));
            assert!(prepare(window, cx).is_err());
            assert_eq!(editor.read(cx).selected_range(), 0..0);
        });
    }
}
