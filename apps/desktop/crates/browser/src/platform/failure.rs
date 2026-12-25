use super::{Event, Events, location};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Failure {
    Network,
    Unauthorized,
    Http(u16),
    Terminated,
    Unavailable,
    Offline,
    Certificate,
    Timeout,
    Dns,
    Refused,
    Redirects,
    Interrupted,
    Unreachable,
    #[cfg(target_os = "macos")]
    Insecure,
}

impl Failure {
    pub fn proxy(value: &str) -> Option<Self> {
        Some(match value {
            "dns" => Self::Dns,
            "refused" => Self::Refused,
            "timeout" => Self::Timeout,
            "unreachable" => Self::Unreachable,
            "failed" => Self::Network,
            _ => return None,
        })
    }

    pub fn needs_diagnosis(self) -> bool {
        matches!(
            self,
            Self::Network | Self::Http(502) | Self::Refused | Self::Interrupted
        )
    }

    #[cfg(any(test, not(target_os = "macos")))]
    pub fn empty_gateway(status: u32, length: Option<&str>) -> bool {
        status == 502 && length.is_some_and(|size| size.trim() == "0")
    }
}

impl Events {
    pub(super) fn failed_load(&self, reason: Failure, url: &str) {
        if self.plugin.is_none()
            && self.accepts_navigation(url)
            && let Some(target) = location::document(url)
            && !self.reflects_password(target.as_str())
        {
            self.send(Event::FailedAt(reason, target));
        } else {
            self.send(Event::Failed(reason));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::rc::Rc;

    #[test]
    fn empty_gateway_excludes_legitimate_pages_and_unknown_body_lengths() {
        assert!(Failure::empty_gateway(502, Some("0")));
        assert!(Failure::empty_gateway(502, Some(" 0 ")));
        assert!(!Failure::empty_gateway(502, None));
        assert!(!Failure::empty_gateway(502, Some("19")));
        for code in [200, 204, 404, 500, 503] {
            assert!(!Failure::empty_gateway(code, Some("0")));
        }
    }

    #[test]
    fn handles_each_machine_proxy_failure_without_trusting_arbitrary_text() {
        for (key, failure) in [
            ("dns", Failure::Dns),
            ("refused", Failure::Refused),
            ("timeout", Failure::Timeout),
            ("unreachable", Failure::Unreachable),
            ("failed", Failure::Network),
        ] {
            assert_eq!(Failure::proxy(key), Some(failure));
        }
        assert!(Failure::proxy("connect to another address").is_none());
        assert!(Failure::Interrupted.needs_diagnosis());
        assert!(!Failure::Certificate.needs_diagnosis());
    }

    #[test]
    fn retry_preserves_the_failed_page_without_crossing_browser_boundaries() {
        let (sender, receiver) = async_channel::unbounded();
        let events = Events {
            sender,
            plugin: None,
            password: Some(Rc::from("sample-secret-value")),
            popup: None,
            preview: None,
        };
        events.failed_load(
            Failure::Refused,
            "http://ipv4-127-0-0-1.proxy.localhost:4242/seeds?day=3",
        );
        let Event::FailedAt(Failure::Refused, url) = receiver.try_recv().unwrap() else {
            panic!()
        };
        assert_eq!(url.as_str(), "http://127.0.0.1:4242/seeds?day=3");
        for bad in [
            "file:///tmp/unsafe",
            "https://user:password@example.org",
            "codevisor://signed-in",
            "https://example.org/sample-secret-value",
            "https://example.org/v1/plugins/panes/secret/",
        ] {
            events.failed_load(Failure::Network, bad);
            assert!(matches!(
                receiver.try_recv(),
                Ok(Event::Failed(Failure::Network))
            ));
        }
        let preview = Events {
            preview: Some(crate::platform::Preview::Html),
            ..events
        };
        preview.failed_load(Failure::Unavailable, "https://example.org");
        assert!(matches!(
            receiver.try_recv(),
            Ok(Event::Failed(Failure::Unavailable))
        ));
        assert!(receiver.is_empty());
    }
}
