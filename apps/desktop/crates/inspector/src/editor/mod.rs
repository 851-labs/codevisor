mod backup;
mod buffer;
mod conflict;
mod find;
mod indent;
mod lightbox;
mod links;
mod markup;
mod media;
mod menu;
mod rename;
mod session;
mod shared;
mod store;
mod syntax;
mod view;

pub use lightbox::WorkspaceFile;
use media::Rendered;
pub use media::{HtmlPreview, HtmlPreviewFactory};
pub(crate) use session::Sessions;
use shared::SharedDocument;
pub(crate) use store::Documents;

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
use gpui_component::input::{
    EditorState, InputEditsEvent, InputEvent, InputState, Position, Rope, RopeExt,
};
use std::time::Duration;

pub(super) struct Source {
    lightbox: Option<lightbox::Lightbox>,
    client: Client,
    location: Location,
    editor: Entity<EditorState>,
    focus: FocusHandle,
    line: Entity<InputState>,
    search: Option<find::Find>,
    syntax: syntax::Syntax,
    pub(crate) document: Entity<SharedDocument>,
    applied: Option<u64>,
    pending_viewport: Option<session::Viewport>,
    covered: bool,
    media_version: Option<String>,
    reviewing: Option<conflict::ConflictReview>,
    preview: bool,
    kind: Option<Kind>,
    viewer: Option<Rendered>,
    markup_scroll: ScrollHandle,
    wrap: bool,
    numbers: bool,
    show_line: bool,
    pending_line: Option<u32>,
    message: Option<String>,
}

impl EventEmitter<InspectorEvent> for Source {}
impl EventEmitter<FileRoute> for Source {}

impl Source {
    fn new(
        document: Entity<SharedDocument>,
        session: Option<session::Session>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        #[cfg(target_os = "macos")]
        desktop_ui::source::register(cx);
        document.update(cx, SharedDocument::attach);
        cx.on_release(|this, cx| this.document.update(cx, SharedDocument::detach))
            .detach();
        let client = document.read(cx).client.clone();
        let location = document.read(cx).location.clone();
        let kind = Kind::media(location.name());
        let session = session.unwrap_or_else(|| session::Session {
            preview: kind.is_some() && !document.read(cx).content.buffer.dirty,
            wrap: false,
            numbers: true,
            markup_scroll: ScrollHandle::new(),
            viewport: None,
        });
        let editor = cx.new(|cx| {
            EditorState::new(window, cx)
                .language(language(location.name()))
                .line_number(session.numbers)
                .soft_wrap(session.wrap)
        });
        let line = cx.new(|cx| InputState::new(window, cx).placeholder("Line:column"));
        let mut source = Self {
            lightbox: None,
            client,
            location,
            document,
            editor,
            focus: cx.focus_handle(),
            line,
            search: None,
            syntax: syntax::Syntax::default(),
            applied: None,
            pending_viewport: session.viewport,
            covered: false,
            media_version: None,
            reviewing: None,
            kind,
            preview: session.preview,
            viewer: None,
            markup_scroll: session.markup_scroll,
            wrap: session.wrap,
            numbers: session.numbers,
            show_line: false,
            pending_line: None,
            message: None,
        };
        source.bind(window, cx);
        source.sync(window, cx);
        source
    }

    fn bind(&self, window: &mut Window, cx: &mut Context<Self>) {
        cx.observe_window_activation(window, |this, window, cx| {
            if this.observe_disk(window, cx) {
                this.document
                    .update(cx, |doc, cx| doc.activation(window.is_window_active(), cx));
            }
        })
        .detach();
        cx.subscribe_in(
            &self.editor,
            window,
            |this, _, event: &InputEditsEvent, window, cx| {
                this.edited(event, window, cx);
            },
        )
        .detach();
        cx.subscribe(&self.editor, |this, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Blur) && this.document.read(cx).debounce.is_some() {
                this.document.update(cx, SharedDocument::flush_autosave);
            }
        })
        .detach();
        cx.observe(&self.editor, |_, _, cx| cx.notify()).detach();
        cx.observe_global::<gpui_component::Theme>(|this, cx| this.syntax.recolor(cx))
            .detach();
        cx.subscribe_in(
            &self.line,
            window,
            |this, _, event: &InputEvent, window, cx| match event {
                InputEvent::PressEnter { .. } => this.go(window, cx),
                InputEvent::Change => cx.notify(),
                _ => {}
            },
        )
        .detach();
        cx.subscribe_in(
            &self.document,
            window,
            |this, doc, _: &shared::Poll, window, cx| {
                if window.is_window_active() && this.observe_disk(window, cx) {
                    doc.update(cx, SharedDocument::refresh);
                }
            },
        )
        .detach();
        cx.observe_in(&self.document, window, |this, _, window, cx| {
            this.sync(window, cx)
        })
        .detach();
    }

    fn observe_disk(&self, window: &Window, cx: &App) -> bool {
        !self.location.saved() && self.focus.is_rendered(window) && self.current_page(cx)
    }

    fn editor_ready(&self, cx: &App) -> bool {
        let content = &self.document.read(cx).content;
        let editor = self.editor.read(cx);
        self.editable(cx)
            && self.current_page(cx)
            && editor.is_editable()
            && !editor.is_composing()
            && self.applied == Some(content.revision)
            && editor.text() == &content.text
    }

    fn edited(&mut self, event: &InputEditsEvent, window: &mut Window, cx: &mut Context<Self>) {
        if !self.editable(cx) || !self.current_page(cx) {
            self.install(window, cx);
            return;
        }
        let was_dirty = self.buffer(cx).dirty;
        let text = event.edits().last().map_or_else(
            || self.editor.read(cx).text().clone(),
            |(_, text)| text.clone(),
        );
        let revision = self
            .document
            .update(cx, |doc, cx| doc.edit(text, event, cx));
        self.applied = Some(revision);
        self.refresh_syntax(cx);
        self.refresh_find(cx);
        if matches!(self.viewer, Some(Rendered::Html { .. })) {
            self.update_media(window, cx);
        }
        if !was_dirty && self.buffer(cx).dirty {
            cx.emit(FileRoute::Pin(self.location.path.clone()));
        }
    }

    fn buffer<'a>(&self, cx: &'a App) -> &'a Buffer {
        &self.document.read(cx).content.buffer
    }

    pub(super) fn loaded(&self, cx: &App) -> bool {
        if self.location.saved() || matches!(self.buffer(cx).issue, Some(Issue::Missing)) {
            return false;
        }
        if self.document.read(cx).media().is_some() && !self.has_text(cx) {
            return matches!(&self.viewer, Some(Rendered::Media(viewer)) if viewer.read(cx).loaded());
        }
        self.buffer(cx).base.is_some()
    }

    fn sync(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let doc = self.document.read(cx);
        let buffer = &doc.content.buffer;
        let renamed = self.location.path != doc.location.path;
        let changed = buffer.base.is_some() && self.applied != Some(doc.content.revision);
        let direct = doc.media().is_some() && !self.has_text(cx);
        let media_version = if self.has_text(cx) {
            None
        } else {
            buffer.version()
        };
        let reload =
            self.media_version != media_version && (!direct || self.media_version.is_some());
        self.media_version = media_version;

        if let Some(review) = &self.reviewing
            && (review.revision != doc.content.revision
                || !matches!(&buffer.issue, Some(Issue::Conflict(latest)) if latest.version == review.version))
        {
            self.reviewing = None;
        }
        if renamed {
            self.retarget(doc.location.clone(), cx);
        }
        if changed {
            if self.applied.is_none() && self.buffer(cx).dirty {
                self.recovered(window, cx);
            }
            self.install(window, cx);
        }
        let refresh_preview = if direct {
            self.viewer.is_none() || reload
        } else {
            changed || reload
        };
        if renamed || refresh_preview {
            self.update_media(window, cx);
            self.position_after_load(window, cx);
        }
        cx.notify();
    }

    fn recovered(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.pending_viewport.is_none() && self.lightbox.is_none() {
            self.preview = false;
        }
        cx.defer_in(window, |this, _, cx| {
            if this.buffer(cx).dirty {
                cx.emit(FileRoute::Pin(this.location.path.clone()));
            }
        });
    }

    fn retarget(&mut self, location: Location, cx: &mut Context<Self>) {
        let syntax = language(location.name());
        let changed = language(self.location.name()) != syntax;
        self.location = location;
        if changed {
            self.editor
                .update(cx, |editor, cx| editor.set_highlighter(syntax, cx));
            self.refresh_syntax(cx);
        }
        self.message = None;
        self.kind = Kind::media(self.location.name());
        if !self.can_preview() {
            self.preview = self.kind.is_some();
        }
    }

    fn refresh(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.document.update(cx, SharedDocument::refresh);
        if let Some(kind) = self.document.read(cx).media()
            && !self.has_text(cx)
        {
            self.message = None;
            self.show_media(kind, window, cx);
        }
    }

    fn save(&self, recreate: bool, cx: &mut Context<Self>) {
        if self.editing_allowed(cx) && self.current_page(cx) {
            self.document.update(cx, |doc, cx| doc.save(recreate, cx));
        }
    }

    pub(super) fn focus(&self, window: &mut Window, cx: &mut App) {
        if self.show_line && self.can_find(cx) {
            self.line.update(cx, |state, cx| state.focus(window, cx));
        } else if let Some(Rendered::Media(viewer)) = &self.viewer
            && self.reviewing.is_none()
        {
            viewer.update(cx, |viewer, cx| viewer.focus(window, cx));
        } else if self.can_find(cx) && !self.preview {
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
            self.cancel_find_navigation();
            self.pending_viewport = None;
            self.show_line = false;
            if self.has_text(cx) {
                self.jump(Position::new(line.saturating_sub(1), 0), cx);
            } else if self.buffer(cx).base.is_none() && self.kind.is_none_or(Kind::supports_source)
            {
                self.preview = false;
                self.pending_line = Some(line);
            }
        } else if rendered && self.can_preview() && !self.preview {
            self.cancel_find_navigation();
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
            && self.has_text(cx)
        {
            self.jump(Position::new(line.saturating_sub(1), 0), cx);
        }
        if self.focus.is_focused(window) {
            self.focus(window, cx);
        }
    }

    pub(super) fn can_find(&self, cx: &App) -> bool {
        self.has_text(cx) && self.reviewing.is_none()
    }

    fn show_source(&mut self) {
        self.cancel_find_navigation();
        self.preview = false;
        self.viewer = None;
        self.show_line = false;
    }

    fn prompt_line(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.interrupt_find(window, cx);
        self.show_line = true;
        self.line.update(cx, |state, cx| {
            state.focus(window, cx);
            state.select_all(window, cx);
        });
        cx.notify();
    }

    fn go(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.show_line || !self.can_find(cx) {
            return;
        }
        let value = self.line.read(cx).value();
        let Some(pos) = parse_position(&value) else {
            return;
        };
        self.jump(pos, cx);
        self.focus(window, cx);
    }

    fn jump(&mut self, pos: Position, cx: &mut Context<Self>) {
        self.show_source();
        self.pending_viewport = None;
        self.editor.update(cx, |state, cx| {
            state.unfold_at(Position::new(pos.line, 0), cx);
            let offset = cursor_offset(state.text(), pos);
            state.set_selected_range(offset..offset, cx);
        });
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
        let windows = Rope::from("ab\r\n\r\nz");
        assert_eq!(cursor_offset(&windows, Position::new(1, 0)), 4);
        assert_eq!(cursor_offset(&windows, Position::new(2, 0)), 6);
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
