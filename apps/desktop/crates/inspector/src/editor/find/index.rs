use super::*;

#[derive(PartialEq)]
pub(super) struct Request {
    text: Rope,
    query: SharedString,
    options: Options,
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
        let Some(search) = self.search.as_mut().filter(|s| s.open) else {
            return;
        };
        let query = search.query.read(cx).value();
        if query.is_empty() {
            search.clear(cx);
            cx.notify();
            return;
        }
        let request = Request {
            text: self.editor.read(cx).text().clone(),
            query,
            options: search.options,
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
        let Some(search) = self.search.as_mut().filter(|s| s.open) else {
            return;
        };
        let editor = self.editor.read(cx);
        if !request.current(
            search.indexed.as_ref(),
            editor.text(),
            &search.query.read(cx).value(),
            search.options,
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
    use super::{Arc, Options, Request, Rope};

    fn request(text: &str) -> Arc<Request> {
        Arc::new(Request {
            text: Rope::from(text),
            query: "tide".into(),
            options: Options::default(),
        })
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
