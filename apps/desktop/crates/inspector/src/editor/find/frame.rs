use super::{Find, Matches, Options, Source};
use crate::{Document, FilePane};
use anyhow::{Context as _, Result, ensure};
use desktop_core::Client;
use gpui::{App, Context, Entity, Focusable, Window};
use gpui_component::input::{EditorState, InputState};
use std::{cell::OnceCell, ops::Range};

impl FilePane {
    pub fn prepare_find_frame(
        &self,
        client: &Client,
        path: &str,
        first: &OnceCell<Option<Range<usize>>>,
        window: &mut Window,
        cx: &mut App,
        prepare: impl FnOnce(&Entity<InputState>, &mut Window, &mut App) -> Result<bool>,
    ) -> Result<bool> {
        if !self.prepare_source_frame(path, window, cx)? {
            return Ok(false);
        }
        self.frame_source(path, cx)?.update(cx, |source, cx| {
            ensure!(
                client.is_worktree_preview()
                    && client.verified_server_id().is_some()
                    && source.matches_frame(client, path, cx)
                    && !source.covered
                    && source.lightbox.is_none(),
                "Find requires the selected local file."
            );
            let search = source.active_find(cx).context("File Find is not open.")?;
            ensure!(
                !search.settings.replace
                    && search.settings.options == Options::default()
                    && search.query.focus_handle(cx).is_focused(window),
                "File Find changed during capture."
            );
            if !prepare(&search.query, window, cx)? {
                return Ok(false);
            }
            source.prepare_find_result(first, window, cx)
        })
    }
}

impl Source {
    fn prepare_find_result(
        &mut self,
        first: &OnceCell<Option<Range<usize>>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        let search = self.active_find(cx).context("File Find is not open.")?;
        let editor = self.editor.read(cx);
        let results = search.frame_results(editor, cx)?;
        match Action::for_results(results, first, editor.selected_range())? {
            Action::Waiting => Ok(false),
            Action::Empty => Ok(true),
            Action::Next => {
                ensure!(
                    self.dispatch(Document::NextMatch, window, cx),
                    "Could not select the first file match."
                );
                Ok(false)
            }
            Action::Show(selection) => {
                let viewport = editor
                    .input_bounds()
                    .intersect(&window.visual_viewport_bounds());
                let visible = editor
                    .range_to_bounds(&selection)
                    .is_some_and(|bounds| viewport.intersects(&bounds));
                if !visible {
                    self.select_match(selection, cx);
                }
                Ok(visible && self.editor.read(cx).has_selection_focus(window, cx))
            }
        }
    }
}

impl Find {
    fn frame_results(&self, editor: &EditorState, cx: &App) -> Result<Option<&Matches>> {
        ensure!(self.error.is_none(), "The file search failed.");
        if self.running.is_some()
            || self.marked_rows.is_none()
            || self.marked_rows != editor.visible_row_range()
        {
            return Ok(None);
        }
        let request = self
            .indexed
            .as_ref()
            .context("Missing file search request.")?;
        ensure!(
            request.matches(
                editor.text(),
                &self.query.read(cx).value(),
                self.settings.options
            ),
            "The file search results are stale."
        );
        Ok(self.matches.as_ref())
    }
}

#[derive(Debug, PartialEq)]
enum Action {
    Waiting,
    Empty,
    Next,
    Show(Range<usize>),
}

impl Action {
    fn for_results(
        results: Option<&Matches>,
        first: &OnceCell<Option<Range<usize>>>,
        selection: Range<usize>,
    ) -> Result<Self> {
        let Some(hits) = results else {
            return Ok(Self::Waiting);
        };
        let current = hits.first();
        let Some(expected) = first.get() else {
            let action = if current.is_some() {
                Self::Next
            } else {
                Self::Empty
            };
            ensure!(first.set(current).is_ok(), "File Find already advanced.");
            return Ok(action);
        };
        ensure!(
            *expected == current,
            "The file search results changed during capture."
        );
        if let Some(range) = current {
            ensure!(
                selection == range,
                "The selected file match changed during capture."
            );
            return Ok(Self::Show(selection));
        }
        Ok(Self::Empty)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_frame_advances_once_and_keeps_the_first_match_across_layout_passes() {
        let hits = Matches::new("a Pearl and pearl".into(), "pearl", Options::default()).unwrap();
        let first = OnceCell::new();
        let step = |hits, selection| Action::for_results(hits, &first, selection);
        assert_eq!(step(None, 0..0).unwrap(), Action::Waiting);
        assert_eq!(step(Some(&hits), 0..0).unwrap(), Action::Next);
        assert_eq!(step(Some(&hits), 2..7).unwrap(), Action::Show(2..7));
        assert_eq!(step(None, 2..7).unwrap(), Action::Waiting);
        assert_eq!(step(Some(&hits), 2..7).unwrap(), Action::Show(2..7));
        assert!(step(Some(&hits), 12..17).is_err());
    }

    #[test]
    fn zero_file_matches_complete_without_sending_next() {
        let hits = Matches::new("a Pearl".into(), "missing", Options::default()).unwrap();
        let first = OnceCell::new();
        let step = |hits| Action::for_results(hits, &first, 0..0);
        assert_eq!(step(None).unwrap(), Action::Waiting);
        assert_eq!(step(Some(&hits)).unwrap(), Action::Empty);
        assert_eq!(step(Some(&hits)).unwrap(), Action::Empty);
        let changed = Matches::new("missing".into(), "missing", Options::default()).unwrap();
        assert!(step(Some(&changed)).is_err());
    }
}
