use super::*;
use crate::editor::buffer::SharedBuffer;

#[derive(PartialEq)]
pub(super) struct Request {
    text: Rope,
    query: SharedString,
    options: Options,
}

impl Settings {
    fn request(
        &self,
        content: &SharedBuffer,
        applied: Option<u64>,
        editor: &Rope,
        query: SharedString,
    ) -> Option<Request> {
        if !self.open
            || query.is_empty()
            || !content.has_text()
            || applied != Some(content.revision)
        {
            return None;
        }
        Some(Request {
            text: editor.clone(),
            query,
            options: self.options,
        })
    }
}

impl Request {
    fn run(&self) -> Option<Matches> {
        Matches::new(self.text.to_string(), &self.query, self.options).ok()
    }

    fn background(&self) -> bool {
        self.text.len() > 64 * 1024 || self.query.len() > 1024
    }

    fn current(
        self: &Arc<Self>,
        indexed: Option<&Arc<Self>>,
        editor: &Rope,
        query: &str,
        options: Options,
    ) -> bool {
        indexed.is_some_and(|active| Arc::ptr_eq(active, self))
            && self.matches(editor, query, options)
    }

    pub(super) fn matches(&self, editor: &Rope, query: &str, options: Options) -> bool {
        editor == &self.text && self.query.as_ref() == query && self.options == options
    }
}

impl Source {
    pub(in crate::editor) fn can_step(&self, cx: &App) -> bool {
        self.has_matches(cx)
            || self
                .active_find(cx)
                .is_some_and(|search| search.running.is_some())
    }

    pub(in crate::editor) fn refresh_find(&mut self, cx: &mut Context<Self>) {
        let Some(search) = self.search.as_mut().filter(|s| s.settings.open) else {
            return;
        };
        let content = &self.document.read(cx).content;
        let editor = self.editor.read(cx);
        let query = search.query.read(cx).value();
        let Some(request) = search
            .settings
            .request(content, self.applied, editor.text(), query)
        else {
            search.clear(cx);
            cx.notify();
            return;
        };
        if search.indexed.as_deref() == Some(&request) {
            return;
        }
        search.clear(cx);
        let request = Arc::new(request);
        search.indexed = Some(request.clone());
        if request.background() {
            search.running = Some(cx.spawn(async move |weak, cx| {
                cx.background_executor()
                    .timer(Duration::from_millis(60))
                    .await;
                let scan = request.clone();
                let hits = cx.background_spawn(async move { scan.run() }).await;
                let _ = weak.update(cx, |this, cx| this.finish_find(&request, hits, cx));
            }));
            cx.notify();
        } else {
            self.finish_find(&request, request.run(), cx);
        }
    }

    fn finish_find(
        &mut self,
        request: &Arc<Request>,
        hits: Option<Matches>,
        cx: &mut Context<Self>,
    ) {
        let Some(search) = self.search.as_mut().filter(|s| s.settings.open) else {
            return;
        };
        let editor = self.editor.read(cx);
        if !request.current(
            search.indexed.as_ref(),
            editor.text(),
            &search.query.read(cx).value(),
            search.settings.options,
        ) {
            self.refresh_find(cx);
            return;
        }
        search.running = None;
        search.matches = hits;
        search.error = search
            .matches
            .is_none()
            .then_some("The search text is too long.");
        let position = editor.selected_range();
        if let Some(backwards) = search.navigation.take_step(&position)
            && !search.busy(cx)
            && !editor.is_composing()
            && let Some(target) = search
                .matches
                .as_ref()
                .and_then(|hits| hits.next(&position, backwards))
            && self.active_find(cx).is_some()
            && self.current_page(cx)
        {
            self.select_match(target, cx);
        }
        if let Some(search) = &mut self.search {
            search.paint(&self.editor, cx);
        }
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::{Arc, Options, Request, Rope, Settings, SharedBuffer};
    use crate::{document::Issue, editor::media::file_snapshot};

    fn request(text: &str) -> Arc<Request> {
        Arc::new(Request {
            text: Rope::from(text),
            query: "tide".into(),
            options: Options::default(),
        })
    }

    #[test]
    fn a_pane_search_waits_for_the_new_text_and_rebuilds_matches_after_a_failed_load() {
        let bar = Settings {
            open: true,
            replace: true,
            options: Options {
                exact: true,
                word: true,
            },
        };
        let scan = |file: &SharedBuffer, applied| {
            bar.request(file, applied, &file.text, "pearl".into())
                .and_then(|request| request.run())
        };
        let mut first = SharedBuffer::default();
        let a = file_snapshot("/a.md", "1", Some("pearl"));
        first.receive(None, Ok(Some(a)), false);
        let hits = scan(&first, Some(first.revision)).unwrap();
        assert_eq!(hits.next(&(0..0), false), Some(0..5));

        let mut next = SharedBuffer::default();
        assert!(scan(&next, None).is_none());
        next.receive(None, Err(Issue::Failure("offline".into())), false);
        assert!(scan(&next, None).is_none());
        let mut b = file_snapshot("/b.md", "1", Some("Pearl pearly (pearl)"));
        b.writable = false;
        next.receive(None, Ok(Some(b.clone())), false);
        assert!(scan(&next, None).is_none());
        let hits = scan(&next, Some(next.revision)).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits.next(&(0..0), false), Some(14..19));
        assert!(!bar.replacing(next.buffer.editable()));

        b.writable = true;
        next.receive(next.buffer.version(), Ok(Some(b)), false);
        assert!(bar.replacing(next.buffer.editable()));
    }

    #[test]
    fn only_loaded_text_can_produce_a_match_count_even_when_it_is_empty() {
        let bar = Settings {
            open: true,
            ..Settings::default()
        };
        let mut file = SharedBuffer::default();
        let search = |file: &SharedBuffer| {
            bar.request(file, Some(file.revision), &file.text, "pearl".into())
        };
        let binary = file_snapshot("/b", "1", None);
        file.receive(None, Ok(Some(binary)), false);
        assert!(search(&file).is_none());
        let binary_revision = file.revision;
        let empty = file_snapshot("/b", "2", Some(""));
        file.receive(file.buffer.version(), Ok(Some(empty)), false);
        assert_ne!(file.revision, binary_revision);
        assert!(
            bar.request(&file, Some(binary_revision), &file.text, "pearl".into())
                .is_none()
        );
        assert_eq!(search(&file).unwrap().run().unwrap().len(), 0);

        let text_revision = file.revision;
        let blank = file_snapshot("/b", "3", Some(""));
        file.receive(file.buffer.version(), Ok(Some(blank)), false);
        assert_eq!(file.revision, text_revision);

        let binary = file_snapshot("/b", "4", None);
        file.receive(file.buffer.version(), Ok(Some(binary)), false);
        assert_ne!(file.revision, text_revision);
        assert!(search(&file).is_none());
    }

    #[test]
    fn delayed_results_require_the_same_request_even_after_an_identical_search_reopens() {
        let first = request("tide");
        let later = request("tide");
        let accept = |active, text: &str, query: &str, options| {
            first.current(active, &Rope::from(text), query, options)
        };
        let original = Some(&first);
        assert!(accept(original, "tide", "tide", Options::default()));
        assert!(!accept(None, "tide", "tide", Options::default()));
        assert!(!accept(Some(&later), "tide", "tide", Options::default()));
        assert!(!accept(original, "edited", "tide", Options::default()));
        assert!(!accept(original, "tide", "other", Options::default()));
        assert!(!accept(
            original,
            "tide",
            "tide",
            Options {
                exact: true,
                word: false
            }
        ));
    }

    #[test]
    fn large_documents_and_pasted_queries_leave_the_ui_thread() {
        assert!(!request("high tide").background());
        assert!(request(&"a".repeat(128 * 1024)).background());
        let mut long_query = request("tide");
        Arc::get_mut(&mut long_query).unwrap().query = "x".repeat(4096).into();
        assert!(long_query.background());
    }
}
