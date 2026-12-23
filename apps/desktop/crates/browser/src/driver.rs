use crate::{
    BrowserEvent, BrowserPane, Phase, Session,
    cookies::Profiles,
    error::PageError,
    navigation::{Proxy, Visit},
    platform::{self, Action, Config, Event, Events, Failure, WebView},
    plugin::{self, Message, Plugin},
};
use desktop_core::{Client, background};
use futures::FutureExt;
use gpui::{Context, Window};
use std::{rc::Rc, time::Duration};
use url::Url;

struct Opening {
    config: Config,
    restored: Option<Url>,
}

impl Opening {
    async fn prepare(
        client: Client,
        id: String,
        plugin: Option<Result<Plugin, plugin::Failure>>,
        dark: bool,
        restore: bool,
        profile: Option<String>,
    ) -> Result<Self, PageError> {
        if let Some(plugin) = plugin {
            let launch = plugin
                .map_err(PageError::plugin)?
                .launch(&client, dark)
                .await
                .map_err(PageError::plugin)?;
            return Ok(Self {
                config: Config::Plugin {
                    launch,
                    pane_id: id,
                    dark,
                },
                restored: None,
            });
        }
        let profile = profile.ok_or_else(PageError::missing_profile)?;
        let (proxy, restored) = tokio::join!(Proxy::connect(&client, profile), async {
            if restore {
                Visit::restore(&client, &id).await
            } else {
                None
            }
        });
        let proxy = proxy.map_err(|_| PageError {
            title: "Couldn’t Open Page",
            detail: "Pages load through your Codevisor machine. Check that it’s connected and try again.".into(),
        })?;
        Ok(Self {
            config: Config::Browser(proxy),
            restored,
        })
    }
}

impl BrowserPane {
    pub(super) fn start(
        &mut self,
        restore: bool,
        retried: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.detach();
        self.phase = Phase::Opening;
        self.page.loading = true;
        let (client, id, plugin, dark) = (
            self.client.clone(),
            self.pane_id.clone(),
            self.plugin.clone(),
            self.dark,
        );
        let profile = self.controls.as_ref().map(|c| c.profile.key.clone());
        self.driver = Some(cx.spawn_in(window, async move |weak, cx| {
            let opening = background(async move { Ok(Opening::prepare(client, id, plugin, dark, restore, profile).await) }).await;
            let (tx, rx) = async_channel::unbounded();
            let installed = weak.update_in(cx, |pane, window, cx| {
                let Ok(opening) = opening else {
                    pane.fail(Failure::Unavailable, cx);
                    return false;
                };
                let opening = match opening {
                    Ok(opening) => opening,
                    Err(error) => {
                        pane.show_error(error, cx);
                        return false;
                    }
                };
                let events = Events::new(tx, &opening.config);
                let Ok(view) = WebView::new(&opening.config, events, window, cx) else {
                    pane.fail(Failure::Unavailable, cx);
                    return false;
                };
                if let Some(restored) = opening.restored {
                    pane.page.url = restored;
                    pane.update_address(window, cx);
                }
                let (browser, launch) = match opening.config {
                    Config::Browser(proxy) => {
                        let profile = cx.default_global::<Profiles>().get(&proxy.profile);
                        (Some((proxy, profile)), None)
                    }
                    Config::Plugin { launch, .. } => (None, Some(launch.url)),
                };
                pane.session = Some(Session { view: Rc::new(view), browser, launch });
                cx.notify();
                true
            });
            if !matches!(installed, Ok(true)) { return; }
            let mut retried = retried;
            while let Ok(event) = rx.recv().await {
                if let Event::Ready = event {
                    let Ok(Some((view, profile, client))) = weak.update(cx, |pane, _| {
                        let session = pane.session.as_ref()?;
                        Some((session.view.clone(), session.browser.as_ref().map(|(_, p)| p.clone()), pane.client.clone()))
                    }) else { return };
                    if let Some(profile) = profile {
                        let result = profile.synchronize(&view, &client).await;
                        if result.is_err() {
                            let _ = weak.update(cx, |pane, cx| pane.show_error(PageError {
                                title: "Couldn’t Open Page",
                                detail: "Couldn’t synchronize browser state. Check the connection and try again.".into(),
                            }, cx));
                            return;
                        }
                    }
                }
                if weak.update_in(cx, |pane, window, cx| pane.receive(event, &mut retried, window, cx)).is_err() {
                    break;
                }
            }
        }));
        cx.notify();
    }

    pub(super) fn detach(&mut self) {
        self.driver = None;
        self.polling = None;
        self.diagnosis = None;
        self.activation = None;
        self.session = None;
    }

    fn receive(
        &mut self,
        event: Event,
        retried: &mut bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match event {
            Event::Ready => {
                let Some(session) = &mut self.session else {
                    return;
                };
                let url = session
                    .launch
                    .take()
                    .unwrap_or_else(|| platform::target(&self.page.url));
                session.view.navigate(&url);
                if let Some((_, profile)) = &session.browser {
                    let profile = profile.clone();
                    let view = Rc::downgrade(&session.view);
                    let client = self.client.clone();
                    let hidden = self.hidden.clone();
                    self.polling = Some(cx.spawn(async move |_, cx| {
                        loop {
                            let interval =
                                Duration::from_secs(if hidden.get().is_some() { 30 } else { 2 });
                            cx.background_executor().timer(interval).await;
                            let Some(view) = view.upgrade() else { break };
                            profile.poll(&view, &client, interval).await;
                        }
                    }));
                }
                self.phase = Phase::Showing;
                if self.focus.is_focused(window) {
                    self.focus_page(window, cx);
                }
            }
            Event::Download(name, transfer) => {
                if let Some(c) = &self.controls {
                    self.page.download_started();
                    self.update_address(window, cx);
                    c.downloads
                        .update(cx, |downloads, cx| downloads.request(name, transfer, cx));
                }
            }
            Event::DownloadFailed => {
                if let Some(c) = &self.controls {
                    self.page.download_started();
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
                    self.activation = None;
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
                    let last_url = self.page.last_visit.as_ref().map(|v| v.url.clone());
                    if let Some(visit) = self.page.apply(snapshot) {
                        let changed = last_url.as_deref() != Some(&visit.url);
                        cx.emit(BrowserEvent::Title(visit.title.clone()));
                        self.publish(visit, changed, cx);
                    }
                    self.update_address(window, cx);
                    if previously_loading
                        && !self.page.loading
                        && self.controls.as_ref().is_some_and(|c| c.find.visible)
                    {
                        self.run_find(0);
                    }
                }
            }
            Event::Failed(reason) => {
                let renew = matches!(
                    reason,
                    Failure::Terminated | Failure::Unauthorized | Failure::Http(407)
                );
                if renew && !*retried {
                    self.start(false, true, window, cx);
                } else {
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
            Event::Emit(event) => cx.emit(event),
            Event::Plugin(message) => self.plugin_message(message, cx),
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
                self.command(command, window, cx)
            }
            #[cfg(not(target_os = "macos"))]
            Event::Key(platform::keys::Shortcut::Desktop(stroke)) => {
                if self.hidden.get().is_none() {
                    window.defer(cx, move |window, cx| {
                        window.dispatch_keystroke(stroke, cx);
                    });
                }
            }
        }
        cx.notify();
    }

    fn plugin_message(&mut self, message: Message, cx: &mut Context<Self>) {
        if self.plugin.is_none() || !matches!(self.phase, Phase::Showing) {
            return;
        }
        match message {
            Message::Title(title) => cx.emit(BrowserEvent::Title(title)),
            Message::Session(id) => cx.emit(BrowserEvent::OpenSession(id)),
            Message::Open(url) => cx.open_url(url.as_str()),
            Message::Script(script) => {
                if let Some(session) = &self.session {
                    session.view.script(&script);
                }
            }
            Message::Failed => self.show_error(PageError::plugin(plugin::Failure::Failed), cx),
            Message::Teardown => {
                self.detach();
                self.phase = Phase::Closed;
            }
        }
    }

    pub(super) fn show_error(&mut self, error: PageError, cx: &mut Context<Self>) {
        self.page.loading = false;
        self.phase = Phase::Failed(error);
        cx.notify();
    }

    fn fail(&mut self, reason: Failure, cx: &mut Context<Self>) {
        if self.plugin.is_some() {
            let error = match reason {
                Failure::Unauthorized => plugin::Failure::Expired,
                _ => plugin::Failure::Failed,
            };
            self.show_error(PageError::plugin(error), cx);
            return;
        }
        self.show_error(PageError::load(reason, &self.page.url), cx);
        if matches!(
            reason,
            Failure::Network | Failure::Http(502) | Failure::Refused
        ) {
            let client = self.client.clone();
            let url = self.page.url.clone();
            self.diagnosis = Some(desktop_ui::run(
                cx,
                async move { Ok(PageError::diagnose(client, url).await) },
                |pane, response, cx| {
                    if let Ok(Some(error)) = response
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
        if let Some(c) = &self.controls {
            c.history
                .update(cx, |history, _| history.record(visit.clone()));
        }
        let view = Rc::downgrade(view);
        let profile = profile.clone();
        let pane_id = self.pane_id.clone();
        let prior = self.publication.take();
        // Keep PUTs ordered even when an SPA changes its title several times.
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
                        if changed {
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

    pub(super) fn activate(&mut self, hidden_for: Duration, cx: &mut Context<Self>) {
        if self.page.loading
            || !matches!(self.phase, Phase::Showing)
            || hidden_for < Duration::from_secs(30)
        {
            return;
        }
        let Some(Session {
            view,
            browser: Some((_, profile)),
            ..
        }) = &self.session
        else {
            return;
        };
        let (client, id, profile, view) = (
            self.client.clone(),
            self.pane_id.clone(),
            profile.clone(),
            view.clone(),
        );
        let prior = self.publication.clone();
        self.activation = Some(cx.spawn(async move |weak, cx| {
            if let Some(prior) = prior {
                prior.await;
            }
            let _ = profile.synchronize(&view, &client).await;
            let result = background(async move { Ok(Visit::restore(&client, &id).await) }).await;
            if let Ok(Some(target)) = result {
                let _ = weak.update(cx, |pane, _| {
                    if !pane.page.loading && pane.page.url != target {
                        view.navigate(&platform::target(&target));
                    }
                });
            }
        }));
    }

    pub(super) fn perform(&self, action: Action) {
        if let Some(session) = &self.session {
            session.view.perform(action);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_relay_never_derives_browser_state_from_its_temporary_port() {
        let client = Client::remote("http://127.0.0.1:4321", "test-only".into()).unwrap();
        assert!(crate::BrowserProfile::for_client(&client).is_none());
        let Some(Err(error)) =
            Opening::prepare(client, "pane".into(), None, false, true, None).now_or_never()
        else {
            panic!("Missing machine identity should prevent network access")
        };
        assert_eq!(error.title, "Browser profile unavailable");
        assert!(!error.detail.contains("127.0.0.1"));
        for direct in ["http://127.0.0.1:4321", "https://remote.example"] {
            assert!(
                crate::BrowserProfile::for_client(&Client::new(direct, None).unwrap()).is_some()
            );
        }
    }
}
