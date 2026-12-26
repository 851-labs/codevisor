mod index;
mod matches;
#[cfg(test)]
mod tests;
mod view;

use super::*;
use gpui_component::{
    ActiveTheme,
    input::{Escape, RangeDecoration, RangeDecorationCollection, RangeDecorationStyle},
};
use index::Request;
use matches::{Matches, Options, Replacement};
use std::ops::Range;
use std::sync::Arc;

pub(super) struct Find {
    query: Entity<InputState>,
    replacement: Entity<InputState>,
    options: Options,
    open: bool,
    replace: bool,
    indexed: Option<Arc<Request>>,
    running: Option<Task<()>>,
    step: Option<(Range<usize>, bool)>,
    matches: Option<Matches>,
    marks: RangeDecorationCollection,
    marked_rows: Option<Range<usize>>,
    error: Option<&'static str>,
}

impl Find {
    fn new(editor: &Entity<EditorState>, window: &mut Window, cx: &mut Context<Source>) -> Self {
        let query = cx.new(|cx| InputState::new(window, cx).placeholder("Find in file"));
        let replacement = cx.new(|cx| InputState::new(window, cx).placeholder("Replace with"));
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
            query,
            replacement,
            marks,
            marked_rows: None,
            open: false,
            replace: false,
            options: Options::default(),
            indexed: None,
            running: None,
            step: None,
            matches: None,
            error: None,
        }
    }

    fn busy(&self, cx: &App) -> bool {
        self.query.read(cx).is_composing() || self.replacement.read(cx).is_composing()
    }

    fn clear(&mut self, cx: &mut App) {
        self.running = None;
        self.step = None;
        self.indexed = None;
        self.matches = None;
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
        if !self.can_find(cx) || !self.current_page(cx) || window.has_active_prompt() {
            return;
        }
        self.show_source();
        let editable = self.editable(cx);
        let search = self
            .search
            .get_or_insert_with(|| Find::new(&self.editor, window, cx));
        search.open = true;
        search.replace = replace && editable;
        let editor = self.editor.read(cx);
        let range = editor.selected_range();
        let same_line = editor.text().offset_to_point(range.start).row
            == editor.text().offset_to_point(range.end).row;
        let selected = (same_line && !range.is_empty()).then(|| editor.selected_text().to_string());
        search.query.update(cx, |state, cx| {
            if let Some(selected) = selected.filter(|value| !value.contains(['\r', '\n'])) {
                state.set_value(selected, window, cx);
            }
            state.focus(window, cx);
            state.select_all(window, cx);
        });
        self.editor.update(cx, |editor, cx| {
            editor.set_selection_focus(Some(self.focus.clone()), cx)
        });
        self.refresh_find(cx);
        cx.notify();
    }

    pub(super) fn active_find(&self, cx: &App) -> Option<&Find> {
        self.search
            .as_ref()
            .filter(|s| s.open && !self.preview && !self.show_line && self.can_find(cx))
    }

    pub(super) fn has_matches(&self, cx: &App) -> bool {
        self.active_find(cx)
            .and_then(|search| search.matches.as_ref())
            .is_some_and(|hits| hits.len() > 0)
    }

    pub(super) fn close_find(&mut self, cx: &mut Context<Self>) {
        if let Some(search) = self.search.as_mut().filter(|s| s.open) {
            search.open = false;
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
            search.step = Some((selection, backwards));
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

    fn select_match(&self, range: Range<usize>, cx: &mut Context<Self>) {
        self.editor.update(cx, |editor, cx| {
            editor.unfold_at(editor.text().offset_to_position(range.start), cx);
            editor.set_selected_range(range, cx);
        });
        cx.notify();
    }

    fn replace_matches(&mut self, all: bool, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_use_find(window, cx) || !self.editable(cx) {
            return;
        }
        let content = &self.document.read(cx).content;
        let editor = self.editor.read(cx);
        if !editor.is_editable()
            || self.applied != Some(content.revision)
            || editor.text() != &content.text
        {
            return;
        }
        self.refresh_find(cx);
        let Some(search) = self.search.as_mut().filter(|s| s.replace) else {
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
                self.editor
                    .update(cx, |editor, cx| editor.replace_all(next, window, cx));
            }
            Ok(Replacement::Selection) => {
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
