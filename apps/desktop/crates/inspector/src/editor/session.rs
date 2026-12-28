use super::*;
use crate::{FilePane, InspectorProfile};
use gpui_component::input::InputEdit;
use std::ops::Range;

const CAPACITY: usize = 32;

#[derive(Default)]
pub(crate) struct Sessions {
    files: Vec<(String, Session)>,
    find: Option<SavedFind>,
}

#[derive(Default)]
pub(super) struct SavedFind {
    pub(super) query: SharedString,
    pub(super) replacement: SharedString,
    pub(super) settings: find::Settings,
}

struct Restored {
    file: Option<Session>,
    find: Option<SavedFind>,
}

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
        let restored = self.resume(&location.path);
        let source = cx.new(|cx| {
            let mut source = Source::new(document, restored.file, window, cx);
            if let Some(find) = restored.find {
                source.restore_find(find, window, cx);
            }
            source
        });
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
        self.save(
            source.location.path.clone(),
            Session::capture(source, cx),
            source.pane_find(cx),
        );
    }

    fn save(&mut self, path: String, session: Session, find: Option<SavedFind>) {
        self.find = find;
        self.files.retain(|(p, _)| !FilePane::same_path(p, &path));
        self.files.push((path, session));
    }

    fn resume(&mut self, path: &str) -> Restored {
        Restored {
            file: self.take_file(path),
            find: self.find.take(),
        }
    }

    fn take_file(&mut self, path: &str) -> Option<Session> {
        if let Some(index) = self
            .files
            .iter()
            .position(|(p, _)| FilePane::same_path(p, path))
        {
            return Some(self.files.remove(index).1);
        }
        if self.files.len() >= CAPACITY {
            self.files.remove(0);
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
        self.refresh_syntax(None, cx);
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
    use super::{SavedFind, Session, Sessions, Viewport, shift};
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
        let find = SavedFind {
            query: "pearl".into(),
            replacement: "shell".into(),
            ..SavedFind::default()
        };
        left.save(r"C:\work\note.md".into(), session(17, true), Some(find));
        right.save(r"C:\work\note.md".into(), session(6, false), None);
        let next = left.resume("C:/work/other.md");
        assert!(next.file.is_none());
        let mut find = next.find.unwrap();
        assert_eq!(find.query, "pearl");
        assert_eq!(find.replacement, "shell");
        find.query = "wave".into();
        left.save("C:/work/other.md".into(), session(4, false), Some(find));
        let restored = left.resume("c:/Work/Note.md");
        assert_eq!(restored.find.unwrap().query, "wave");
        let note = restored.file.unwrap();
        assert!(note.preview && note.wrap && !note.numbers);
        assert_eq!(note.markup_scroll.offset().y, px(-300.));
        let viewport = note.viewport.unwrap();
        assert_eq!(viewport.selections, vec![(17..20, true), (1..1, false)]);
        assert_eq!(viewport.offset, point(px(-10.), px(-120.)));
        let other = right.resume("C:/work/note.md");
        assert!(other.find.is_none());
        let other = other.file.unwrap();
        assert!(!other.preview);
        assert_eq!(other.viewport.unwrap().selections[0].0, 6..9);
    }

    #[test]
    fn a_return_visit_at_capacity_protects_the_resumed_file_from_eviction() {
        let mut history = Sessions::default();
        for n in 0..32 {
            history.save(n.to_string(), session(n, false), None);
        }
        let first = history.resume("0").file.unwrap();
        history.save("0".into(), first, None);
        assert!(history.resume("new").file.is_none());
        assert!(history.resume("1").file.is_none());
        assert!(history.resume("0").file.is_some());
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
