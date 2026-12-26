use crate::{
    History, Kind, Line, TranscriptPane, common_ends,
    rows::{self, RowUpdate},
};
use gpui::Context;
use std::sync::Arc;

impl TranscriptPane {
    pub(crate) fn project(&mut self, cx: &mut Context<Self>) {
        self.project_update(None, cx);
    }

    pub(super) fn project_update(&mut self, previous: Option<&History>, cx: &mut Context<Self>) {
        if self.feed.is_none() {
            return;
        }
        let mut update = self.project_rows(previous);
        if let (Some(Line::Message(last)), Some(Line::Message(previous))) =
            (update.lines.last_mut(), self.rows.last())
            && last.id == previous.id
            && let (Kind::Waiting(current), Kind::Waiting(shown)) = (&mut last.kind, &previous.kind)
        {
            Arc::make_mut(current).retain_previous(shown);
        }
        self.measure_changes(&update);
        let keep = update.keep;
        update.apply(&mut self.rows);
        self.selection.remap(&self.rows);
        if keep == 0 && self.plugins.reconcile(&self.rows) {
            self.remeasure_apps(cx);
        }
        self.refresh_search(keep, cx);
        cx.notify();
    }

    fn project_rows(&self, previous: Option<&History>) -> RowUpdate {
        if let Some(conversation) = &self.conversation {
            return RowUpdate::replace(conversation.rows(
                &self.history,
                &self.disclosure,
                self.interactive(),
            ));
        }
        let chat = self.host.is_some();
        if let Some(previous) = previous
            && let Some(update) =
                RowUpdate::streaming(previous, &self.history, &self.rows, &self.disclosure, chat)
        {
            return update;
        }
        RowUpdate::replace(if chat {
            rows::timeline(&self.history, &self.disclosure)
        } else {
            rows::archive(&self.history, &self.disclosure)
        })
    }

    fn measure_changes(&mut self, update: &RowUpdate) {
        let start = update.keep;
        let old = &self.rows[start..];
        let rows = &update.lines;
        let (prefix, suffix) = common_ends(old, rows);
        if prefix + suffix != rows.len() || old.len() != rows.len() {
            self.prefetch.spliced(start + prefix);
            self.list.splice_focusable(
                start + prefix..self.rows.len() - suffix,
                rows[prefix..rows.len() - suffix]
                    .iter()
                    .map(|row| self.question_focus(row)),
            );
        }
        for i in (0..prefix).chain(rows.len() - suffix..rows.len()) {
            let before = if i < prefix {
                i
            } else {
                old.len() - (rows.len() - i)
            };
            if !rows[i].unchanged(&old[before])
                || (self.bot_thread.is_reader() || self.conversation.is_some())
                    && i == rows.len() - suffix
                || rows[i].message().is_some_and(|row| row.kind == Kind::Error)
                || start == 0 && (before == 0) != (i == 0)
                || (before + 1 == old.len()) != (i + 1 == rows.len())
            {
                self.list.remeasure_items(start + i..start + i + 1);
            }
        }
    }
}
