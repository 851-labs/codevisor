use std::cell::RefCell;

#[derive(Default)]
pub(super) struct Loading(RefCell<Option<Pending>>);

struct Pending {
    id: u64,
    target: String,
    empty_gateway: bool,
}

pub(super) struct Completion {
    pub target: String,
    pub empty_gateway: bool,
}

impl Loading {
    pub fn start(&self, id: u64) {
        self.navigate(id, String::new());
    }

    pub fn navigate(&self, id: u64, target: String) {
        self.0.replace(Some(Pending {
            id,
            target,
            empty_gateway: false,
        }));
    }

    pub fn active(&self) -> bool {
        self.0.borrow().is_some()
    }

    pub fn gateway(&self, url: &str, destination: &str, length: &str) {
        if destination != "document" || url.is_empty() {
            return;
        }
        if let Some(page) = &mut *self.0.borrow_mut()
            && page.target.split('#').next() == url.split('#').next()
        {
            page.empty_gateway = super::Failure::empty_gateway(502, Some(length));
        }
    }

    pub fn finish(&self, id: u64) -> bool {
        self.complete(id, None).is_some()
    }

    pub fn complete(&self, id: u64, status: Option<i32>) -> Option<Completion> {
        let page = self.0.borrow_mut().take_if(|nav| nav.id == id)?;
        Some(Completion {
            target: page.target,
            empty_gateway: page.empty_gateway && status == Some(502),
        })
    }

    pub fn cancel(&self) {
        self.0.take();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_current_empty_document_can_become_a_gateway_error() {
        let loading = Loading::default();
        let page = "http://localhost:4400/path";
        let url = format!("{page}#section");
        for (dest, length, expected) in [
            ("document", "0", true),
            ("document", "10", false),
            ("iframe", "0", false),
            ("empty", "0", false),
            ("", "0", false),
        ] {
            loading.navigate(1, url.clone());
            loading.gateway(page, dest, length);
            let done = loading.complete(1, Some(502)).unwrap();
            assert_eq!(done.empty_gateway, expected);
            assert_eq!(done.target, url);
        }
        loading.navigate(2, url.clone());
        loading.gateway(page, "document", "0");
        loading.navigate(3, "https://other.test/".into());
        loading.gateway(page, "document", "0");
        assert!(loading.complete(2, Some(502)).is_none());
        assert!(!loading.complete(3, Some(502)).unwrap().empty_gateway);
        loading.navigate(4, url);
        loading.gateway(page, "document", "0");
        assert!(!loading.complete(4, Some(200)).unwrap().empty_gateway);
    }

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
