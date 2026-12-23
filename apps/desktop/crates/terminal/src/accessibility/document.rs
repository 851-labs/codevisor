//! Only an active screen reader needs scrollback. Cache full-screen text for
//! the same interval as the Swift surface. Keep selection and geometry live.
use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use alacritty_terminal::{Term, event::EventListener, grid::Dimensions, index::Line};

use super::{Run, text_runs};

const REFRESH_INTERVAL: Duration = Duration::from_millis(500);

pub(crate) struct Document {
    pub(super) history: usize,
    pub(super) runs: Vec<Run>,
    refresh_after: Instant,
}

#[derive(Default)]
pub(crate) struct Cache {
    document: Option<Arc<Document>>,
    pub(crate) deadline: Option<Instant>,
}

impl Cache {
    pub(crate) fn changed(&mut self) {
        self.deadline = self.document.as_ref().map(|doc| doc.refresh_after);
    }

    pub(crate) fn read<T: EventListener>(
        &mut self,
        term: &Term<T>,
        now: Instant,
    ) -> Option<Arc<Document>> {
        let history = term.history_size();
        if history == 0 {
            // The normal paint snapshot already contains the entire document.
            *self = Self::default();
            return None;
        }
        if self.deadline.is_some_and(|deadline| now >= deadline) {
            *self = Self::default();
        }
        let doc = self.document.get_or_insert_with(|| {
            let cursor = term.renderable_content().cursor.point;
            let rows = (term.topmost_line().0..term.bottommost_line().0 + 1)
                .map(|i| &term.grid()[Line(i)][..]);
            Arc::new(Document {
                history,
                runs: text_runs(rows, history + cursor.line.0 as usize, cursor.column.0),
                refresh_after: now + REFRESH_INTERVAL,
            })
        });
        Some(doc.clone())
    }
}
