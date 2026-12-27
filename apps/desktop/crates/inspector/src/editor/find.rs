#[cfg(debug_assertions)]
mod frame;
mod index;
mod matches;
mod navigation;
mod pane;
#[cfg(test)]
mod tests;
mod view;
mod viewport;

use super::*;
use gpui_component::{
    ActiveTheme,
    input::{Escape, RangeDecoration, RangeDecorationCollection, RangeDecorationStyle},
};
use index::Request;
use matches::{Matches, Options, Replacement};
use navigation::Navigation;
use session::SavedFind;
use std::ops::Range;
use std::sync::Arc;

pub(super) struct Find {
    settings: Settings,
    query: Entity<InputState>,
    replacement: Entity<InputState>,
    indexed: Option<Arc<Request>>,
    running: Option<Task<()>>,
    navigation: Navigation,
    reveal: Option<Range<usize>>,
    matches: Option<Matches>,
    marks: RangeDecorationCollection,
    marked_rows: Option<Range<usize>>,
    error: Option<&'static str>,
}

#[derive(Clone, Copy, Default)]
pub(super) struct Settings {
    options: Options,
    open: bool,
    replace: bool,
}

impl Find {
    fn new(
        saved: SavedFind,
        editor: &Entity<EditorState>,
        window: &mut Window,
        cx: &mut Context<Source>,
    ) -> Self {
        let query = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder("Find in file")
                .default_value(saved.query)
        });
        let replacement = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder("Replace with")
                .default_value(saved.replacement)
        });
        cx.subscribe(&query, |this, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                this.refresh_find(cx);
            }
        })
        .detach();
        cx.subscribe(&replacement, |this, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change)
                && let Some(search) = &mut this.search
                && search.matches.is_some()
                && search.error.take().is_some()
            {
                cx.notify();
            }
        })
        .detach();
        let marks = editor.update(cx, |state, cx| {
            state.create_range_decorations_collection(vec![], cx)
        });
        Self {
            settings: saved.settings,
            query,
            replacement,
            marks,
            marked_rows: None,
            indexed: None,
            running: None,
            navigation: Navigation::Idle,
            reveal: None,
            matches: None,
            error: None,
        }
    }

    fn busy(&self, cx: &App) -> bool {
        self.query.read(cx).is_composing() || self.replacement.read(cx).is_composing()
    }

    fn clear(&mut self, cx: &mut App) {
        self.running = None;
        self.navigation.cancel_step();
        self.indexed = None;
        self.matches = None;
        self.reveal = None;
        self.marked_rows = None;
        self.error = None;
        self.marks.clear(cx);
    }

    fn paint(&mut self, editor: &Entity<EditorState>, cx: &mut App) {
        let Some(matches) = &self.matches else {
            return;
        };
        let editor = editor.read(cx);
        let Some(rows) = editor.visible_row_range() else {
            return;
        };
        if self.marked_rows.as_ref() == Some(&rows) {
            return;
        }
        let visible =
            editor.text().line_start_offset(rows.start)..editor.text().line_start_offset(rows.end);
        self.marked_rows = Some(rows);
        let color = cx.theme().warning.opacity(0.32);
        let highlights = matches
            .highlights(visible)
            .into_iter()
            .map(|span| {
                RangeDecoration::new(span)
                    .with_style(RangeDecorationStyle::Fill)
                    .with_color(color)
            })
            .collect();
        self.marks.set(highlights, cx);
    }
}

impl Source {
    pub(crate) fn find(&mut self, replace: bool, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_open_find(window, cx) {
            return;
        }
        self.show_source();
        let editable = self.editable(cx);
        let search = self
            .search
            .get_or_insert_with(|| Find::new(SavedFind::default(), &self.editor, window, cx));
        let editor = self.editor.read(cx);
        let seed =
            search
                .settings
                .show(replace && editable, editor.text(), editor.selected_range());
        search.query.update(cx, |state, cx| {
            if let Some(selected) = seed {
                state.set_value(selected, window, cx);
            }
            state.focus(window, cx);
            state.select_all(window, cx);
        });
        self.bind_find(cx);
        cx.notify();
    }

    pub(super) fn active_find(&self, cx: &App) -> Option<&Find> {
        self.search
            .as_ref()
            .filter(|s| s.settings.open && self.can_find(cx))
    }

    pub(super) fn has_matches(&self, cx: &App) -> bool {
        self.active_find(cx)
            .and_then(|search| search.matches.as_ref())
            .is_some_and(|hits| hits.len() > 0)
    }

    pub(super) fn close_find(&mut self, cx: &mut Context<Self>) {
        if let Some(search) = self.search.as_mut().filter(|s| s.settings.open) {
            search.settings.open = false;
            search.clear(cx);
            self.editor
                .update(cx, |editor, cx| editor.set_selection_focus(None, cx));
            cx.notify();
        }
    }

    pub(super) fn dismiss_find(&mut self, _: &Escape, window: &mut Window, cx: &mut Context<Self>) {
        if self.can_use_find(window, cx) {
            self.close_find(cx);
            self.focus(window, cx);
            cx.stop_propagation();
        }
    }

    fn can_use_find(&self, window: &Window, cx: &App) -> bool {
        !window.has_active_prompt()
            && self.current_page(cx)
            && self.active_find(cx).is_some_and(|search| !search.busy(cx))
            && !self.editor.read(cx).is_composing()
    }

    pub(super) fn find_step(
        &mut self,
        backwards: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.can_use_find(window, cx) {
            return;
        }
        let selection = self.editor.read(cx).selected_range();
        if let Some(search) = self
            .search
            .as_mut()
            .filter(|search| search.running.is_some())
        {
            search.navigation = Navigation::Step(selection, backwards);
            return;
        }
        if let Some(range) = self
            .active_find(cx)
            .and_then(|search| search.matches.as_ref())
            .and_then(|hits| hits.next(&selection, backwards))
        {
            self.select_match(range, cx);
        }
    }

    fn select_match(&mut self, range: Range<usize>, cx: &mut Context<Self>) {
        self.show_source();
        self.pending_viewport = None;
        if let Some(search) = &mut self.search {
            search.reveal = Some(range.clone());
        }
        self.editor.update(cx, |editor, cx| {
            editor.unfold_at(editor.text().offset_to_position(range.start), cx);
            editor.set_selected_range(range, cx);
        });
        cx.notify();
    }

    fn replace_matches(&mut self, all: bool, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_use_find(window, cx) || !self.editor_ready(cx) {
            return;
        }
        self.refresh_find(cx);
        let Some(search) = self.search.as_mut().filter(|s| s.settings.replace) else {
            return;
        };
        let Some(hits) = search.matches.as_ref().filter(|hits| hits.len() > 0) else {
            return;
        };
        let replacement = search.replacement.read(cx).value();
        let editor = self.editor.read(cx);
        let result = if all {
            hits.replace_all(&replacement).map(Replacement::All)
        } else {
            hits.replace(
                editor.selected_range(),
                editor.selections().len() == 1,
                &replacement,
            )
        };
        search.error = None;
        match result {
            Ok(Replacement::All(next)) => {
                self.show_source();
                self.editor
                    .update(cx, |editor, cx| editor.replace_all(next, window, cx));
            }
            Ok(Replacement::Selection) => {
                self.show_source();
                self.editor
                    .update(cx, |editor, cx| editor.replace(replacement, window, cx));
                self.refresh_find(cx);
                self.find_step(false, window, cx);
            }
            Ok(Replacement::Select(range)) => self.select_match(range, cx),
            Ok(Replacement::None) => {}
            Err(_) => search.error = Some("The result would exceed the 4 MiB file limit."),
        }
        cx.notify();
    }
}
