use super::*;
use crate::{FilePane, InspectorProfile};
use gpui_component::input::InputEdit;
use std::ops::Range;

const CAPACITY: usize = 32;

#[derive(Default)]
pub(crate) struct Sessions(Vec<(String, Session)>);

pub(super) struct Session {
    pub(super) preview: bool,
    pub(super) wrap: bool,
    pub(super) numbers: bool,
    pub(super) markup_scroll: ScrollHandle,
    pub(super) viewport: Option<Viewport>,
}

impl Sessions {
    pub(crate) fn open(
        &mut self,
        profile: Option<&InspectorProfile>,
        client: &Client,
        location: &Location,
        window: &mut Window,
        cx: &mut Context<FilePane>,
    ) -> Entity<Source> {
        let document = Documents::open(profile, client, location, cx);
        let session = self.resume(&location.path);
        let source = cx.new(|cx| Source::new(document, session, window, cx));
        let mut previous = source.read(cx).status(cx);
        cx.observe(&source, move |_, source, cx| {
            let next = source.read(cx).status(cx);
            if next != previous {
                previous = next;
                cx.notify();
            }
        })
        .detach();
        source
    }

    pub(crate) fn remember(&mut self, source: &Source, cx: &App) {
        self.save(source.location.path.clone(), Session::capture(source, cx));
    }

    fn save(&mut self, path: String, session: Session) {
        self.0.retain(|(p, _)| !FilePane::same_path(p, &path));
        self.0.push((path, session));
    }

    fn resume(&mut self, path: &str) -> Option<Session> {
        if let Some(index) = self
            .0
            .iter()
            .position(|(p, _)| FilePane::same_path(p, path))
        {
            return Some(self.0.remove(index).1);
        }
        if self.0.len() >= CAPACITY {
            self.0.remove(0);
        }
        None
    }
}

impl Session {
    fn capture(source: &Source, cx: &App) -> Self {
        Self {
            preview: source.preview,
            wrap: source.wrap,
            numbers: source.numbers,
            markup_scroll: source.markup_scroll.clone(),
            viewport: source.pending_viewport.clone().or_else(|| {
                source
                    .has_text(cx)
                    .then(|| Viewport::capture(source.editor.read(cx)))
            }),
        }
    }
}

#[derive(Clone)]
pub(super) struct Viewport {
    selections: Vec<(Range<usize>, bool)>,
    offset: Point<Pixels>,
}

impl Viewport {
    fn capture(editor: &EditorState) -> Self {
        Self {
            selections: editor.selections(),
            offset: editor.scroll_offset(),
        }
    }

    fn shift(&mut self, edits: &[InputEdit]) {
        for edit in edits {
            for (range, _) in &mut self.selections {
                shift(range, edit.start_byte..edit.old_end_byte, edit.new_end_byte);
            }
        }
    }

    fn apply(self, editor: &mut EditorState, cx: &mut Context<EditorState>) {
        editor.set_selections(self.selections, cx);
        editor.set_scroll_offset(self.offset, cx);
    }
}

fn shift(range: &mut Range<usize>, replaced: Range<usize>, end: usize) {
    let adjust = |offset: usize| {
        if offset < replaced.start {
            offset
        } else if offset >= replaced.end {
            end + (offset - replaced.end)
        } else {
            offset.min(end)
        }
    };
    if range.end <= replaced.start && range.start < range.end {
        return;
    }
    *range = adjust(range.start)..adjust(range.end);
}

impl Source {
    pub(super) fn install(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let content = &self.document.read(cx).content;
        let revision = content.revision;
        if let Some(previous) = self.applied {
            let viewport = self
                .pending_viewport
                .get_or_insert_with(|| Viewport::capture(self.editor.read(cx)));
            if previous == revision.wrapping_sub(1) {
                viewport.shift(&content.edits);
            }
        }
        self.applied = Some(revision);
        let viewport = self.pending_viewport.clone();
        let text = content.text.clone();
        self.editor.update(cx, |editor, cx| {
            if editor.text() != &text {
                editor.set_value(text.to_string(), window, cx);
            }
            if let Some(viewport) = viewport {
                viewport.apply(editor, cx);
            }
        });
        self.refresh_syntax(cx);
        self.refresh_find(cx);
    }

    fn status(&self, cx: &App) -> (Option<menu::Toggle>, bool, [bool; 4]) {
        use crate::Document;
        let enabled = [
            Document::Save,
            Document::GoToLine,
            Document::NextMatch,
            Document::PreviousMatch,
        ]
        .map(|command| self.can_dispatch(command, cx));
        (self.preview_action(cx), self.loaded(cx), enabled)
    }

    pub(crate) fn flush(&self, cx: &mut App) {
        self.document.update(cx, SharedDocument::flush_autosave);
    }

    pub(crate) fn deleted(&self, cx: &App) -> bool {
        let document = self.document.read(cx);
        let buffer = &document.content.buffer;
        document.active()
            && !buffer.dirty
            && !buffer.saving
            && matches!(buffer.issue, Some(Issue::Missing))
    }
}

#[cfg(test)]
mod tests {
    use super::{Session, Sessions, Viewport, shift};
    use gpui::{ScrollHandle, point, px};

    fn session(offset: usize, preview: bool) -> Session {
        let scroll = point(px(-10.), px(-120.));
        let markup_scroll = ScrollHandle::new();
        markup_scroll.set_offset(point(px(0.), px(-300.)));
        Session {
            preview,
            wrap: true,
            numbers: false,
            markup_scroll,
            viewport: Some(Viewport {
                selections: vec![(offset..offset + 3, true), (1..1, false)],
                offset: scroll,
            }),
        }
    }

    #[test]
    fn returning_to_a_file_restores_only_that_panes_session() {
        let mut left = Sessions::default();
        let mut right = Sessions::default();
        left.save(r"C:\work\note.md".into(), session(17, true));
        right.save(r"C:\work\note.md".into(), session(6, false));
        assert!(left.resume("C:/work/other.md").is_none());
        left.save("C:/work/other.md".into(), session(4, false));
        let note = left.resume("c:/Work/Note.md").unwrap();
        assert!(note.preview && note.wrap && !note.numbers);
        assert_eq!(note.markup_scroll.offset().y, px(-300.));
        let viewport = note.viewport.unwrap();
        assert_eq!(viewport.selections, vec![(17..20, true), (1..1, false)]);
        assert_eq!(viewport.offset, point(px(-10.), px(-120.)));
        let other = right.resume("C:/work/note.md").unwrap();
        assert!(!other.preview);
        assert_eq!(other.viewport.unwrap().selections[0].0, 6..9);
    }

    #[test]
    fn a_return_visit_at_capacity_protects_the_resumed_file_from_eviction() {
        let mut history = Sessions::default();
        for n in 0..32 {
            history.save(n.to_string(), session(n, false));
        }
        let first = history.resume("0").unwrap();
        history.save("0".into(), first);
        assert!(history.resume("new").is_none());
        assert!(history.resume("1").is_none());
        assert!(history.resume("0").is_some());
    }

    #[test]
    fn peer_edits_move_carets_and_keep_insertions_outside_selected_text() {
        for (mut selection, replaced, end, expected) in [
            (2..2, 4..4, 7, 2..2),
            (4..4, 4..4, 8, 8..8),
            (2..4, 4..4, 7, 2..4),
            (4..7, 4..4, 8, 8..11),
            (2..7, 4..4, 8, 2..11),
            (4..7, 1..8, 1, 1..1),
            (4..7, 2..5, 2, 2..4),
            (4..7, 5..8, 5, 4..5),
            (4..7, 0..9, 12, 4..7),
        ] {
            shift(&mut selection, replaced, end);
            assert_eq!(selection, expected);
        }
    }
}
