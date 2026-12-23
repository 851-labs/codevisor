mod backup;
mod conflict;
mod links;
mod markup;
mod media;
mod menu;
mod rename;
use media::Rendered;
mod view;

use crate::{
    FileRoute, InspectorEvent,
    document::{Buffer, Issue},
    drafts::DraftFile,
    git::language,
    location::Location,
    preview::{Kind, Request, Viewer},
    transfer,
};
use desktop_core::Client;
use gpui::{prelude::*, *};
use gpui_component::input::{EditorState, InputEvent, InputState, Position, Rope, RopeExt};
use std::time::Duration;

pub(super) struct Source {
    client: Client,
    location: Location,
    editor: Entity<EditorState>,
    focus: FocusHandle,
    line: Entity<InputState>,
    buffer: Buffer,
    draft: Option<DraftFile>,
    rename: rename::Rename,
    backup_work: Option<Task<()>>,
    backup_error: Option<&'static str>,
    reviewing: Option<conflict::ConflictReview>,
    preview: bool,
    kind: Option<Kind>,
    viewer: Option<Rendered>,
    wrap: bool,
    numbers: bool,
    show_line: bool,
    pending_line: Option<u32>,
    loading: Option<Task<()>>,
    watch: Option<Task<()>>,
    debounce: Option<Task<()>>,
    message: Option<String>,
}

impl EventEmitter<InspectorEvent> for Source {}
impl EventEmitter<FileRoute> for Source {}

impl Source {
    pub fn new(
        client: Client,
        location: Location,
        draft: Option<DraftFile>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let editor = cx.new(|cx| {
            EditorState::new(window, cx)
                .language(language(location.name()))
                .line_number(true)
                .soft_wrap(false)
                .searchable(true)
                .replaceable(true)
        });
        let line = cx.new(|cx| InputState::new(window, cx).placeholder("Line:column"));
        cx.subscribe(&editor, |this, _, event: &InputEvent, cx| match event {
            InputEvent::Change => this.changed(cx),
            InputEvent::Blur if this.debounce.is_some() => this.save(false, cx),
            _ => {}
        })
        .detach();
        cx.observe(&editor, |_, _, cx| cx.notify()).detach();
        cx.subscribe_in(&line, window, |this, _, event: &InputEvent, window, cx| {
            if matches!(event, InputEvent::PressEnter { .. }) {
                this.go(window, cx);
            }
        })
        .detach();
        let kind = Kind::media(location.name());
        let mut source = Self {
            client,
            location,
            editor,
            focus: cx.focus_handle(),
            line,
            buffer: Buffer::default(),
            draft,
            rename: rename::Rename::default(),
            backup_work: None,
            backup_error: None,
            reviewing: None,
            kind,
            preview: kind.is_some(),
            viewer: None,
            wrap: false,
            numbers: true,
            show_line: false,
            pending_line: None,
            loading: None,
            watch: None,
            debounce: None,
            message: None,
        };
        if source.location.saved() {
            source.refresh(window, cx);
        } else {
            source.restore(window, cx);
        }
        cx.on_release(Self::release).detach();
        source
    }

    fn watch_document(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.watch.is_some() || self.location.saved() {
            return;
        }
        self.watch = Some(cx.spawn_in(window, async move |weak, cx| {
            loop {
                cx.background_executor().timer(Duration::from_secs(3)).await;
                let alive = cx.update(|window, cx| {
                    weak.update(cx, |this, cx| {
                        if window.is_window_active()
                            && this.focus.is_rendered(window)
                            && this.buffer.base.is_some()
                        {
                            this.refresh(window, cx);
                        }
                    })
                    .is_ok()
                });
                if !matches!(alive, Ok(true)) {
                    break;
                }
            }
        }));
    }

    fn refresh(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.active() || self.loading.is_some() || self.buffer.saving {
            return;
        }
        let client = self.client.clone();
        let location = self.location.clone();
        if self.buffer.base.is_none()
            && let Some(kind) = self.kind.filter(|kind| *kind != Kind::Svg)
        {
            if !matches!(&self.viewer, Some(Rendered::Media(viewer)) if viewer.read(cx).loading()) {
                self.message = None;
                self.show_media(kind, window, cx);
            }
            return;
        }
        self.watch_document(window, cx);
        let version = self.buffer.version();
        let requested = self.buffer.conditional_version();
        let retry_missing = version.is_some() && !matches!(self.buffer.issue, Some(Issue::Missing));
        self.loading = Some(desktop_ui::run_in(
            window,
            cx,
            async move { Ok(location.read(client, requested, retry_missing).await) },
            move |this, result, window, cx| {
                this.loading = None;
                if !this.active() || this.buffer.saving || this.buffer.version() != version {
                    return;
                }
                let was_dirty = this.buffer.dirty;
                let response = result.unwrap_or_else(|err| Err(Issue::from(err)));
                let replaced =
                    this.buffer
                        .receive(version.clone(), response, this.editor.read(cx).text());
                if replaced {
                    this.install(window, cx);
                }
                if version != this.buffer.version() || this.location.saved() && replaced {
                    this.update_media(window, cx);
                    this.position_after_load(window, cx);
                }
                if was_dirty && !this.buffer.dirty {
                    this.backup(false, cx);
                }
                if let Some(review) = &this.reviewing
                    && !matches!(&this.buffer.issue, Some(Issue::Conflict(latest)) if latest.version == review.version)
                {
                    this.reviewing = None;
                }
                this.schedule_autosave(cx);
            },
        ));
    }

    fn install(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let text = self
            .buffer
            .base
            .as_ref()
            .and_then(|b| b.content.clone())
            .unwrap_or_default();
        self.editor
            .update(cx, |input, cx| input.set_value(text, window, cx));
        self.debounce = None;
    }

    fn changed(&mut self, cx: &mut Context<Self>) {
        if !self.active() {
            return;
        }
        let was_dirty = self.buffer.dirty;
        if self.buffer.changed(self.editor.read(cx).text()) {
            cx.emit(FileRoute::Pin(self.location.path.clone()));
        }
        if was_dirty || self.buffer.dirty {
            self.backup(true, cx);
        }
        self.debounce = None;
        self.schedule_autosave(cx);
        cx.notify();
    }

    fn schedule_autosave(&mut self, cx: &mut Context<Self>) {
        if !self.buffer.can_autosave() {
            self.debounce = None;
        } else if self.debounce.is_none() {
            self.debounce = Some(cx.spawn(async move |weak, cx| {
                cx.background_executor()
                    .timer(Duration::from_millis(500))
                    .await;
                let _ = weak.update(cx, |this, cx| this.save(false, cx));
            }));
        }
        cx.notify();
    }

    pub(super) fn flush_autosave(&mut self, cx: &mut Context<Self>) {
        if self.buffer.can_autosave() {
            self.save(false, cx);
        }
    }

    fn save(&mut self, recreate: bool, cx: &mut Context<Self>) {
        if !self.active() {
            return;
        }
        self.debounce = None;
        let Some(save) = self.buffer.begin(self.editor.read(cx).text(), recreate) else {
            return;
        };
        let client = self.client.clone();
        let path = self.location.path.clone();
        // A pre-save read can be stale even if a rejected save leaves the version unchanged.
        self.loading = None;
        self.backup(false, cx);
        // Keep the document alive while saving, including any edits queued behind this one.
        let source = cx.entity();
        let generation = self.rename.generation;
        cx.spawn(async move |_, cx| {
            if source.read_with(cx, |this, _| {
                !this.active() || this.rename.generation != generation
            }) {
                return;
            }
            let result = desktop_core::spawn(save.send(client, path))
                .await
                .unwrap_or_else(|err| Err(Issue::Failure(err.to_string())));
            source.update(cx, |this, cx| {
                if !this.active() || this.rename.generation != generation {
                    return;
                }
                let again = this.buffer.finish(result, this.editor.read(cx).text());
                if again {
                    this.save(false, cx);
                } else {
                    this.backup(false, cx);
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    fn resolve(&mut self, version: &str, keep: bool, window: &mut Window, cx: &mut Context<Self>) {
        if !self.active()
            || !matches!(&self.buffer.issue, Some(Issue::Conflict(latest)) if latest.version == version)
        {
            return;
        }
        self.reviewing = None;
        self.loading = None;
        self.buffer.resolve(keep, self.editor.read(cx).text());
        self.backup(false, cx);
        if keep {
            self.save(false, cx);
        } else {
            self.install(window, cx);
            self.update_media(window, cx);
        }
        cx.notify();
    }

    fn toggle_wrap(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.wrap = !self.wrap;
        self.editor
            .update(cx, |state, cx| state.set_soft_wrap(self.wrap, window, cx));
        cx.notify();
    }

    pub(super) fn focus(&self, window: &mut Window, cx: &mut App) {
        if self.show_line {
            self.line.update(cx, |state, cx| state.focus(window, cx));
        } else if let Some(Rendered::Media(viewer)) = &self.viewer
            && self.reviewing.is_none()
        {
            viewer.update(cx, |viewer, cx| viewer.focus(window, cx));
        } else if self.has_text() && !self.preview && self.reviewing.is_none() {
            self.editor.update(cx, |state, cx| state.focus(window, cx));
        } else {
            self.focus.focus(window, cx);
        }
    }

    pub(super) fn reveal(
        &mut self,
        line: Option<u32>,
        rendered: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.pending_line = None;
        if let Some(line) = line {
            self.show_line = false;
            if self.has_text() {
                self.preview = false;
                self.viewer = None;
                self.jump(Position::new(line.saturating_sub(1), 0), cx);
            } else if self.buffer.base.is_none() && self.kind.is_none_or(|kind| kind == Kind::Svg) {
                self.preview = false;
                self.pending_line = Some(line);
            }
        } else if rendered && self.can_preview() && !self.preview {
            self.preview = true;
            self.show_line = false;
            self.update_media(window, cx);
        }
        if self.focus.contains_focused(window, cx) {
            self.focus(window, cx);
        }
        cx.notify();
    }

    fn position_after_load(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(line) = self.pending_line.take()
            && self.has_text()
        {
            self.jump(Position::new(line.saturating_sub(1), 0), cx);
        }
        if self.focus.is_focused(window) {
            self.focus(window, cx);
        }
    }

    pub(super) fn find(&mut self, replace: bool, window: &mut Window, cx: &mut Context<Self>) {
        if !self.has_text() || self.reviewing.is_some() {
            return;
        }
        self.preview = false;
        self.viewer = None;
        self.show_line = false;
        self.editor.update(cx, |state, cx| {
            state.focus(window, cx);
            state.open_search(replace && self.buffer.editable(), cx);
        });
        cx.notify();
    }

    fn prompt_line(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.show_line = true;
        self.preview = false;
        self.viewer = None;
        self.line.update(cx, |state, cx| {
            state.focus(window, cx);
            state.select_all(window, cx);
        });
        cx.notify();
    }

    fn go(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let value = self.line.read(cx).value();
        let Some(pos) = parse_position(&value) else {
            return;
        };
        self.jump(pos, cx);
        self.focus(window, cx);
    }

    fn jump(&mut self, pos: Position, cx: &mut Context<Self>) {
        self.editor.update(cx, |state, cx| {
            let offset = cursor_offset(state.text(), pos);
            state.set_selected_range(offset..offset, cx);
        });
        self.show_line = false;
        cx.notify();
    }

    fn copy_file(&mut self, cx: &mut Context<Self>) {
        let file = crate::clipboard::Item::file(self.location.url(), self.location.name());
        self.message = Some("Copying…".into());
        crate::clipboard::copy(self.client.clone(), vec![file], cx, |this, error| {
            this.message = error
        });
        cx.notify();
    }

    fn download(&mut self, cx: &mut Context<Self>) {
        transfer::download(
            self.client.clone(),
            self.location.url(),
            self.location.name(),
            cx,
            |this, result, cx| {
                this.message = transfer::reveal(result, cx);
            },
        );
    }
}

fn cursor_offset(text: &Rope, mut pos: Position) -> usize {
    pos.line = pos.line.min(text.lines_len().saturating_sub(1) as u32);
    text.position_to_offset(&pos)
}

fn parse_position(value: &str) -> Option<Position> {
    let mut parts = value.trim().split(':');
    let row = parts.next()?.parse::<u32>().ok()?.checked_sub(1)?;
    let col = parts
        .next()
        .unwrap_or("1")
        .parse::<u32>()
        .ok()?
        .checked_sub(1)?;
    parts.next().is_none().then(|| Position::new(row, col))
}

#[cfg(test)]
mod tests {
    use super::{Position, Rope, cursor_offset, parse_position};

    #[test]
    fn revealing_a_line_clamps_to_the_document_and_keeps_character_boundaries() {
        let text = Rope::from("abcd\nλ🐈z");
        for (input, expected) in [
            ("1", 0),
            ("999", 5),
            ("2:2", 7),
            ("2:3", 11),
            ("2:999", text.len()),
        ] {
            assert_eq!(
                cursor_offset(&text, parse_position(input).unwrap()),
                expected
            );
        }
        assert_eq!(cursor_offset(&Rope::new(), Position::new(u32::MAX, 9)), 0);
    }

    #[test]
    fn line_navigation_uses_one_based_coordinates() {
        assert_eq!(parse_position(" 12:4 "), Some(Position::new(11, 3)));
        assert_eq!(parse_position("1"), Some(Position::new(0, 0)));
        for invalid in ["", "-1", "0", "2:0", "1:2:3", "2:a"] {
            assert_eq!(parse_position(invalid), None);
        }
    }
}
