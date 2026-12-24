use super::{Event, Events, Frame, Proxy, WebView};
use crate::{BrowserLinkDestination, cookies::Profile, location};
use async_channel::{Receiver, WeakSender};
use gpui::{App, Window};
use std::{cell::Cell, rc::Rc};

const MAX_PENDING_EVENTS: usize = 256;

type Attach = Box<dyn FnOnce(&mut Window, &mut App) -> anyhow::Result<WebView>>;

pub(super) struct PopupScope {
    proxy: Rc<Proxy>,
    profile: Profile,
    state: Cell<State>,
}

#[derive(Clone, Copy, PartialEq)]
enum State {
    Pending,
    Attached,
    Closed,
}

pub(crate) struct PopupRequest {
    sender: WeakSender<Event>,
    destination: BrowserLinkDestination,
    opener: Rc<PopupScope>,
    events: Events,
    receiver: Receiver<Event>,
}

pub(crate) struct PendingPopup {
    opener: Rc<PopupScope>,
    child: Rc<PopupScope>,
    receiver: Receiver<Event>,
    attach: Attach,
}

impl PopupScope {
    pub(super) fn active(&self) -> bool {
        self.state.get() != State::Closed && self.profile.is_active()
    }

    pub(super) fn can_queue(&self, queued: usize) -> bool {
        if self.state.get() == State::Pending && queued >= MAX_PENDING_EVENTS {
            self.close();
        }
        self.state.get() != State::Closed
    }

    pub(super) fn close(&self) {
        self.state.set(State::Closed);
    }
}

impl Events {
    pub(crate) fn enable_popups(&mut self, proxy: Rc<Proxy>, profile: Profile) {
        self.popup = Some(Rc::new(PopupScope {
            proxy,
            profile,
            state: Cell::new(State::Attached),
        }));
    }

    pub(crate) fn allow_popup(&self, url: &str) -> bool {
        if !self.accepts_navigation(url) {
            return false;
        }
        if self.plugin.is_some()
            || location::session(url).is_some()
            || location::sign_in_return(url)
        {
            self.allow(url, Frame::popup(false, false, false));
            return false;
        }
        matches!(url, "" | "about:blank")
            || url.len() <= 16 * 1024 && location::document(url).is_some()
    }

    pub(crate) fn begin_popup(&self, url: &str, frame: Frame) -> Option<super::PopupRequest> {
        let Frame::Popup(destination) = frame else {
            return None;
        };
        if !self.allow_popup(url) {
            return None;
        }
        let Some(opener) = &self.popup else {
            self.allow(url, frame);
            return None;
        };
        let (sender, receiver) = async_channel::unbounded();
        let events = Events {
            sender,
            plugin: None,
            password: self.password.clone(),
            preview: false,
            popup: Some(Rc::new(PopupScope {
                proxy: opener.proxy.clone(),
                profile: opener.profile.clone(),
                state: Cell::new(State::Pending),
            })),
        };
        Some(PopupRequest {
            sender: self.sender.downgrade(),
            destination,
            opener: opener.clone(),
            events,
            receiver,
        })
    }
}

impl PopupRequest {
    pub(crate) fn events(&self) -> Events {
        self.events.clone()
    }

    pub(crate) fn proxy(&self) -> &Proxy {
        &self.opener.proxy
    }

    pub(crate) fn submit(
        self,
        attach: impl FnOnce(&mut Window, &mut App) -> anyhow::Result<WebView> + 'static,
    ) -> bool {
        let Some(sender) = self.sender.upgrade() else {
            return false;
        };
        if !self.opener.can_queue(sender.len()) {
            return false;
        }
        let Some(child) = self.events.popup else {
            return false;
        };
        drop(self.events.sender);
        let pending = PendingPopup {
            opener: self.opener,
            child,
            receiver: self.receiver,
            attach: Box::new(attach),
        };
        pending.active()
            && sender
                .try_send(Event::Popup(pending, self.destination))
                .is_ok()
    }
}

impl PendingPopup {
    pub(crate) fn belongs_to(&self, proxy: &Rc<Proxy>) -> bool {
        Rc::ptr_eq(&self.opener.proxy, proxy)
    }

    pub(crate) fn active(&self) -> bool {
        self.opener.active() && self.child.active() && !self.receiver.is_closed()
    }

    pub(crate) fn attach(
        self,
        window: &mut Window,
        cx: &mut App,
    ) -> anyhow::Result<(WebView, Receiver<Event>)> {
        anyhow::ensure!(self.active(), "Popup closed");
        let view = (self.attach)(window, cx)?;
        anyhow::ensure!(
            self.opener.active() && self.child.active() && !self.receiver.is_closed(),
            "Popup closed"
        );
        self.child.state.set(State::Attached);
        Ok((view, self.receiver))
    }
}

#[cfg(test)]
mod tests;
