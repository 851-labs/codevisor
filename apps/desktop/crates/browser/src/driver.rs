use crate::{
    BrowserEvent, BrowserPane, Phase, Session, Start,
    error::PageError,
    navigation::Visit,
    platform::{self, Action, Event, Failure},
    plugin,
};
use desktop_core::background;
use futures::FutureExt;
use gpui::{Context, Window};
use std::{rc::Rc, time::Duration};

impl BrowserPane {
    pub(super) fn detach(&mut self) {
        self.retention.reset();
        self.session_revision = self.session_revision.wrapping_add(1);
        self.page.clear_session();
        if let Some(c) = &mut self.controls {
            c.zoom_popover = None;
            c.document.reset();
            c.document.clear_icons();
        }
        self.driver = None;
        self.polling = None;
        self.diagnosis = None;
        self.activation.cancel();
        self.session = None;
    }

    pub(super) fn receive(
        &mut self,
        event: Event,
        retried: &mut bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match &event {
            Event::Popup(..) | Event::Route(crate::BrowserRoute::DeveloperTools) => {
                self.retention.protect()
            }
            Event::State(_) | Event::Navigate(_) | Event::Failed(_) | Event::FailedAt(..) => {
                self.retention.invalidate()
            }
            _ => {}
        }
        match event {
            Event::PreviewLoaded(_) | Event::PreviewLink(_) => return,
            Event::Ready => {
                if !matches!(self.phase, Phase::Opening) {
                    return;
                }
                let Some(session) = &mut self.session else {
                    return;
                };
                let url = session
                    .launch
                    .take()
                    .unwrap_or_else(|| platform::target(&self.page.url));
                session.view.navigate(&url);
                self.show_session(window, cx);
            }
            #[cfg(target_os = "windows")]
            Event::Cancelled => {
                self.page.cancel_provisional();
                self.update_address(window, cx);
            }
            Event::Download(name, transfer) => {
                if let Some(c) = &self.controls {
                    let guard = self.retention.download();
                    self.page.cancel_provisional();
                    self.update_address(window, cx);
                    c.downloads.update(cx, |downloads, cx| {
                        downloads.request(name, transfer, guard, cx)
                    });
                }
            }
            Event::DownloadFailed => {
                if let Some(c) = &self.controls {
                    self.page.cancel_provisional();
                    self.update_address(window, cx);
                    c.downloads
                        .update(cx, |downloads, cx| downloads.failed("download".into(), cx));
                }
            }
            Event::State(snapshot) => {
                if !matches!(self.phase, Phase::Showing) {
                    return;
                }
                if snapshot.loading {
                    self.activation.cancel();
                    if let Some(session) = &mut self.session
                        && let Some((_, profile)) = &session.browser
                        && let Some(generation) = profile.loaded_generation()
                    {
                        session.loaded_cookies = generation;
                    }
                } else {
                    *retried = false;
                }
                if self.plugin.is_some() {
                    self.page.loading = snapshot.loading;
                    if !snapshot.loading {
                        self.apply_theme();
                    }
                } else {
                    let previously_loading = self.page.loading;
                    let previous = self.page.url.clone();
                    let last = self.page.last_visit.clone();
                    if let Some(visit) = self.page.apply(snapshot) {
                        if let Some(c) = &self.controls {
                            c.history
                                .update(cx, |history, cx| history.record(visit.clone(), cx));
                        }
                        if last.as_ref() != Some(&visit) {
                            let changed = last.is_none_or(|v| v.url != visit.url);
                            cx.emit(BrowserEvent::Title(visit.title.clone()));
                            self.publish(visit, changed, cx);
                        }
                    }
                    self.update_address(window, cx);
                    let changed = previous != self.page.url;
                    if changed {
                        self.activation.cancel();
                    }
                    if (previously_loading != self.page.loading || changed)
                        && let Some(c) = &mut self.controls
                    {
                        if self.page.loading {
                            c.zoom_popover = None;
                        }
                        c.document.reset();
                        if !self.page.loading {
                            self.inspect_document(true, false);
                        }
                    }
                    if previously_loading
                        && !self.page.loading
                        && self.controls.as_ref().is_some_and(|c| c.find.visible)
                    {
                        self.run_find(0);
                    }
                }
            }
            Event::Failed(reason) | Event::FailedAt(reason, _) => {
                if let Event::FailedAt(_, url) = event {
                    self.page.url = url;
                    self.update_address(window, cx);
                }
                #[cfg(target_os = "macos")]
                if self
                    .session
                    .as_ref()
                    .is_some_and(|session| session.view.page_is_focused(window))
                {
                    window.focus(&self.focus, cx);
                }
                let renew = matches!(
                    reason,
                    Failure::Terminated | Failure::Unauthorized | Failure::Http(407)
                );
                if renew && !*retried && self.opener_id().is_none() {
                    self.start(Start::Renew, window, cx);
                } else {
                    if renew || matches!(self.phase, Phase::Opening) {
                        self.detach();
                    }
                    self.fail(reason, cx);
                }
            }
            Event::Navigate(url) => {
                if let Some(session) = &self.session
                    && self.plugin.is_none()
                {
                    session.view.navigate(&url);
                }
            }
            #[cfg(target_os = "linux")]
            Event::PageFocused => {
                self.finish_edit(window, cx);
                window.focus(&self.focus, cx);
            }
            Event::PagePressed(at) => {
                #[cfg(target_os = "linux")]
                if self
                    .session
                    .as_ref()
                    .is_none_or(|session| !session.view.current_press(at))
                {
                    return;
                }
                if self.covered
                    || !self.visibility.visible()
                    || self.host != window.window_handle()
                    || !matches!(self.phase, Phase::Showing)
                {
                    return;
                }
                self.finish_edit(window, cx);
                #[cfg(not(target_os = "macos"))]
                window.focus(&self.focus, cx);
                cx.emit(BrowserEvent::PagePressed {
                    host: self.host.window_id(),
                    at,
                });
            }
            Event::Emit(event) => cx.emit(event),
            Event::Popup(popup, destination) => self.route_popup(popup, destination, window, cx),
            Event::Route(route) => self.route(route, window, cx),
            Event::CopyLink(url) => cx.write_to_clipboard(gpui::ClipboardItem::new_string(url)),
            Event::Plugin(message) => self.plugin_message(message, window, cx),
            Event::Activity(revision, idle) => self.refresh_if_idle(revision, idle),
            Event::Discardable(revision, page) => {
                self.retention
                    .complete(revision, page.as_ref() == Some(&self.page.url));
                return;
            }
            Event::Document(revision, state) => {
                self.document_result(revision, state, window, cx);
                return;
            }
            Event::Found(revision, counts) => {
                if !self
                    .controls
                    .as_mut()
                    .is_some_and(|c| c.find.accept(revision, counts))
                {
                    return;
                }
            }
            #[cfg(not(target_os = "macos"))]
            Event::Key(platform::keys::Shortcut::Browser(command)) => {
                if self.visibility.visible() {
                    self.command(command, window, cx);
                }
                return;
            }
            #[cfg(not(target_os = "macos"))]
            Event::Key(platform::keys::Shortcut::Desktop(stroke)) => {
                if self.visibility.visible() {
                    window.defer(cx, move |window, cx| {
                        window.dispatch_keystroke(stroke, cx);
                    });
                }
            }
        }
        cx.notify();
    }

    pub(super) fn show_session(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(session) = &self.session else { return };
        if let Some(viewport) = self.viewport() {
            viewport.attach(&session.view);
        } else if self.page.zoom != crate::navigation::DEFAULT_ZOOM {
            session.view.perform(Action::Zoom(self.page.zoom_factor()));
        }
        if let Some((_, profile)) = &session.browser {
            let profile = profile.clone();
            let view = Rc::downgrade(&session.view);
            let client = self.client.clone();
            let visibility = self.visibility.clone();
            self.polling = Some(cx.spawn(async move |weak, cx| {
                loop {
                    let interval = Duration::from_secs(if visibility.visible() { 2 } else { 30 });
                    cx.background_executor().timer(interval).await;
                    let Some(view) = view.upgrade() else { break };
                    if visibility.visible() {
                        let _ = weak.update(cx, |pane, _| pane.inspect_document(false, false));
                    }
                    profile.poll(&view, &client, interval).await;
                }
            }));
        }
        self.phase = Phase::Showing;
        if window.is_window_active() && self.focus.is_focused(window) {
            self.focus_page(window, cx);
        }
    }

    pub(super) fn show_error(&mut self, error: PageError, cx: &mut Context<Self>) {
        self.diagnosis = None;
        self.activation.cancel();
        if let Some(c) = &mut self.controls {
            c.zoom_popover = None;
            c.document.reset();
        }
        self.page.loading = false;
        self.phase = Phase::Failed(error);
        cx.notify();
    }

    pub(super) fn fail(&mut self, reason: Failure, cx: &mut Context<Self>) {
        if self.plugin.is_some() {
            let error = match reason {
                Failure::Unauthorized => plugin::Failure::Expired,
                _ => plugin::Failure::Failed,
            };
            self.show_error(PageError::plugin(error), cx);
            return;
        }
        self.show_error(PageError::load(reason, &self.page.url), cx);
        if reason.needs_diagnosis() {
            let client = self.client.clone();
            let url = self.page.url.clone();
            let target = url.clone();
            self.diagnosis = Some(desktop_ui::run(
                cx,
                async move { Ok(PageError::diagnose(client, url).await) },
                move |pane, response, cx| {
                    if let Ok(Some(error)) = response
                        && pane.page.url == target
                        && matches!(pane.phase, Phase::Failed(_))
                    {
                        pane.show_error(error, cx);
                    }
                },
            ));
        }
    }

    fn publish(&mut self, visit: Visit, changed: bool, cx: &mut Context<Self>) {
        let Some(Session {
            view,
            browser: Some((_, profile)),
            ..
        }) = &self.session
        else {
            return;
        };
        let client = self.client.clone();
        let view = Rc::downgrade(view);
        let profile = profile.clone();
        let pane_id = self.pane_id.clone();
        let prior = self.publication.take();
        self.publication = Some(
            cx.spawn(async move |weak, cx| {
                if let Some(prior) = prior {
                    prior.await;
                }
                if let Some(view) = view.upgrade() {
                    let _ = profile.synchronize(&view, &client).await;
                }
                let write = visit.clone();
                let result =
                    background(async move { write.publish(&client, &pane_id).await }).await;
                let _ = weak.update(cx, |pane, cx| {
                    if result.is_ok() {
                        if changed && pane.page.url.as_str() == visit.url {
                            cx.emit(BrowserEvent::Navigate(visit.url));
                        }
                    } else if pane.page.last_visit.as_ref() == Some(&visit) {
                        pane.page.last_visit = None;
                    }
                });
            })
            .shared(),
        );
    }

    pub(super) fn perform(&self, action: Action) {
        if let Some(session) = &self.session {
            session.view.perform(action);
        }
    }
}
