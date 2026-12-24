use super::{Event, Events};
use crate::{BrowserLinkDestination, BrowserRoute, location};

#[derive(Clone, Copy)]
pub(super) enum LinkAction {
    Tab,
    Window,
    Split,
    Copy,
}

pub(super) const LINK_MENU: [(&str, LinkAction); 4] = [
    ("Open Link in New Tab", LinkAction::Tab),
    ("Open Link in New Window", LinkAction::Window),
    ("Open Link in Split", LinkAction::Split),
    ("Copy Link Address", LinkAction::Copy),
];

#[derive(Clone)]
pub(super) struct Link(String);

impl Events {
    pub(super) fn link(&self, text: &str) -> Option<Link> {
        if self.is_preview()
            || self.plugin.is_some()
            || text.len() > 16 * 1024
            || self.reflects_password(text)
        {
            return None;
        }
        let url = location::document(text).filter(location::shareable)?;
        Some(Link(url.into()))
    }

    pub(super) fn link_action(&self, link: &Link, action: LinkAction, shift: bool) {
        let destination = match action {
            LinkAction::Tab if shift => BrowserLinkDestination::ForegroundTab,
            LinkAction::Tab => BrowserLinkDestination::BackgroundTab,
            LinkAction::Window => BrowserLinkDestination::Window,
            LinkAction::Split => BrowserLinkDestination::SplitRight,
            LinkAction::Copy => {
                self.send(Event::CopyLink(link.0.clone()));
                return;
            }
        };
        self.open_link(link, destination);
    }

    pub(super) fn open_link(&self, link: &Link, destination: BrowserLinkDestination) {
        self.send(Event::Route(BrowserRoute::OpenLink {
            url: link.0.clone(),
            destination,
        }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::rc::Rc;

    #[test]
    fn context_commands_validate_before_opening_or_copying_and_never_expose_proxy_aliases() {
        let (sender, events) = async_channel::unbounded();
        let host = Events {
            sender,
            plugin: None,
            password: Some(Rc::from("test-key")),
            popup: None,
            preview: false,
        };
        for private in [
            "javascript:alert(1)",
            "https://example.test/?ott=one",
            "https://example.test/%74est-key",
            "https://example.test/v1/plugins/apps/view",
            "file:///x",
            "https://u@example.test/",
        ] {
            assert!(host.link(private).is_none());
        }
        assert!(events.is_empty());
        let link = host.link("http://proxy.localhost:4000/read").unwrap();
        use BrowserLinkDestination::*;
        for (action, shift, expected) in [
            (LinkAction::Tab, false, BackgroundTab),
            (LinkAction::Tab, true, ForegroundTab),
            (LinkAction::Window, false, Window),
            (LinkAction::Split, false, SplitRight),
        ] {
            host.link_action(&link, action, shift);
            assert!(
                matches!(events.try_recv(), Ok(Event::Route(BrowserRoute::OpenLink { url, destination }))
                if url == "http://localhost:4000/read" && destination == expected)
            );
        }
        host.link_action(&link, LinkAction::Copy, false);
        assert!(
            matches!(events.try_recv(), Ok(Event::CopyLink(url)) if url == "http://localhost:4000/read")
        );
    }
}
