use std::cell::Cell;

#[derive(Default)]
pub(super) struct Loading(Cell<Option<u64>>);

impl Loading {
    pub fn start(&self, id: u64) {
        self.0.set(Some(id));
    }

    pub fn active(&self) -> bool {
        self.0.get().is_some()
    }

    pub fn finish(&self, id: u64) -> bool {
        if self.0.get() != Some(id) {
            return false;
        }
        self.cancel();
        true
    }

    pub fn cancel(&self) {
        self.0.set(None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cancelled_page_cannot_finish_a_newer_webview_navigation() {
        let loading = Loading::default();
        loading.start(1);
        loading.start(2);
        assert!(!loading.finish(1));
        assert!(loading.active());
        loading.start(2);
        assert!(loading.finish(2));
        assert!(!loading.active());
        assert!(!loading.finish(2));
        loading.start(3);
        loading.cancel();
        assert!(!loading.active());
        assert!(!loading.finish(3));
    }
}
