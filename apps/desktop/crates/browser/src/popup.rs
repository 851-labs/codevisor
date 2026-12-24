use crate::{
    BrowserContext, BrowserLinkDestination, BrowserPane, BrowserProfile, Page, Phase, Session,
    commands,
    platform::{Failure, PendingPopup},
};
use desktop_core::Client;
use gpui::{App, Context, WeakEntity, Window};
use std::rc::Rc;

pub(super) type Handler = dyn Fn(BrowserPopup, BrowserLinkDestination, &mut Window, &mut App);

pub struct BrowserPopup {
    opener: WeakEntity<BrowserPane>,
    opener_id: String,
    revision: u64,
    pending: PendingPopup,
}

struct Source<'a> {
    client: &'a Client,
    profile: &'a BrowserProfile,
    browser: &'a BrowserContext,
    loaded_cookies: u64,
}

impl BrowserPopup {
    pub fn opener_id(&self) -> &str {
        &self.opener_id
    }

    pub fn can_adopt(&self, client: &Client, profile: &BrowserProfile, cx: &App) -> bool {
        self.source(cx).is_some_and(|source| {
            source.client.connection_id() == client.connection_id() && source.profile == profile
        })
    }

    fn source<'a>(&self, cx: &'a App) -> Option<Source<'a>> {
        if !self.pending.active() {
            return None;
        }
        let pane = self.opener.upgrade()?.read(cx);
        if pane.session_revision != self.revision
            || !matches!(pane.phase, Phase::Showing)
            || pane.plugin.is_some()
        {
            return None;
        }
        let profile = &pane.controls.as_ref()?.profile;
        let session = pane.session.as_ref()?;
        let browser = session.browser.as_ref()?;
        if browser.0.profile != profile.key || !self.pending.belongs_to(&browser.0) {
            return None;
        }
        Some(Source {
            client: &pane.client,
            profile,
            browser,
            loaded_cookies: session.loaded_cookies,
        })
    }
}

impl BrowserPane {
    pub fn on_popup(
        mut self,
        handler: impl Fn(BrowserPopup, BrowserLinkDestination, &mut Window, &mut App) + 'static,
    ) -> Self {
        self.popup_handler = Some(Rc::new(handler));
        self
    }

    pub fn opener_id(&self) -> Option<&str> {
        self.session.as_ref()?.opener_id.as_deref()
    }

    pub(super) fn route_popup(
        &self,
        pending: PendingPopup,
        destination: BrowserLinkDestination,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(handler) = self.popup_handler.clone() else {
            return;
        };
        let popup = BrowserPopup {
            opener: cx.weak_entity(),
            opener_id: self.pane_id.clone(),
            revision: self.session_revision,
            pending,
        };
        window.defer(cx, move |window, cx| {
            if popup.source(cx).is_some() {
                handler(popup, destination, window, cx);
            }
        });
    }

    pub fn adopt_popup(
        client: Client,
        pane_id: String,
        popup: BrowserPopup,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut pane = Self::init(client, pane_id, None, Page::blank(), window, cx);
        let Some(source) = popup.source(cx).filter(|source| {
            source.client.connection_id() == pane.client.connection_id()
                && !pane.pane_id.is_empty()
                && !pane.pane_id.eq_ignore_ascii_case(popup.opener_id())
        }) else {
            pane.fail(Failure::Unavailable, cx);
            return pane;
        };
        let profile = source.profile.clone();
        let browser = source.browser.clone();
        let loaded_cookies = source.loaded_cookies;
        let Ok((view, events)) = popup.pending.attach(window, cx) else {
            pane.fail(Failure::Unavailable, cx);
            return pane;
        };
        commands::install(cx);
        pane.install_controls(profile, window, cx);
        #[cfg(target_os = "linux")]
        pane.track_page_input(window, cx);
        pane.session = Some(Session {
            opener_id: Some(popup.opener_id),
            host: Rc::new(window.window_handle()),
            view: Rc::new(view),
            browser: Some(browser),
            launch: None,
            loaded_cookies,
        });
        pane.show_session(window, cx);
        let revision = pane.session_revision;
        pane.driver = Some(cx.spawn(async move |weak, cx| {
            Self::drive(weak, events, revision, false, cx).await;
        }));
        pane
    }
}
