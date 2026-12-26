use crate::{
    BrowserPane, Phase, Session,
    cookies::Profiles,
    error::PageError,
    navigation::{Proxy, Visit},
    platform::{Config, Event, Events, Failure, WebView},
    plugin::{self, Plugin},
};
use desktop_core::{Client, background};
use gpui::{Context, Window};
use std::rc::Rc;
use url::Url;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Start {
    Restore,
    Load,
    Renew,
}

impl Start {
    fn restores(self, page: &Url) -> bool {
        self == Self::Restore && crate::location::shareable(page)
    }
}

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

fn update_host<T>(
    pane: &gpui::WeakEntity<BrowserPane>,
    cx: &mut gpui::AsyncApp,
    update: impl FnOnce(&mut BrowserPane, &mut Window, &mut Context<BrowserPane>) -> T,
) -> anyhow::Result<T> {
    let host = pane.read_with(cx, |pane, _| pane.host)?;
    host.update(cx, |_, window, cx| {
        pane.update(cx, |pane, cx| update(pane, window, cx))
    })?
}

impl BrowserPane {
    pub(super) fn start(&mut self, start: Start, window: &mut Window, cx: &mut Context<Self>) {
        self.detach();
        self.phase = Phase::Opening;
        self.page.begin_loading();
        let (client, id, dark) = (self.client.clone(), self.pane_id.clone(), self.dark);
        let store = self.controls.as_ref().map(|controls| {
            let profile = &controls.profile;
            let cookies = cx.default_global::<Profiles>().get(&profile.key);
            (profile.key.clone(), cookies, profile.register_store(cx))
        });
        let restore = start.restores(&self.page.url);
        self.host = window.window_handle();
        let revision = self.session_revision;
        self.driver = Some(cx.spawn(async move |weak, cx| {
            let Ok(plugin) = weak.read_with(cx, |pane, _| pane.plugin_to_launch()) else {
                return;
            };
            let prepare = |profile| {
                background(async move {
                    Ok(Opening::prepare(client, id, plugin, dark, restore, profile).await)
                })
            };
            let opening = match store {
                Some((key, cookies, registered)) => {
                    cookies
                        .while_active(async move {
                            registered.await?;
                            prepare(Some(key)).await
                        })
                        .await
                }
                None => prepare(None).await,
            };
            let installed = update_host(&weak, cx, |pane, window, cx| {
                if pane.session_revision != revision {
                    return None;
                }
                pane.install(opening, window, cx)
            });
            let Ok(Some(events)) = installed else { return };
            Self::drive(weak, events, revision, start == Start::Renew, cx).await;
        }));
        cx.notify();
    }

    pub(super) async fn drive(
        weak: gpui::WeakEntity<Self>,
        events: async_channel::Receiver<Event>,
        revision: u64,
        mut retried: bool,
        cx: &mut gpui::AsyncApp,
    ) {
        while let Ok(event) = events.recv().await {
            if matches!(event, Event::Ready) {
                let initial = weak.read_with(cx, |pane, _| {
                    if pane.session_revision != revision || !matches!(pane.phase, Phase::Opening) {
                        return None;
                    }
                    let session = pane.session.as_ref()?;
                    let (_, profile) = session.browser.as_ref()?;
                    Some((session.view.clone(), profile.clone(), pane.client.clone()))
                });
                if let Ok(Some((view, profile, client))) = initial {
                    let generation = profile.synchronize(&view, &client).await;
                    let ready = weak.update(cx, |pane, cx| {
                        pane.session_revision == revision && pane.loaded_cookies(generation, cx)
                    });
                    if !matches!(ready, Ok(true)) {
                        return;
                    }
                }
            }
            let sent = update_host(&weak, cx, |pane, window, cx| {
                if pane.session_revision != revision {
                    return false;
                }
                pane.receive(event, &mut retried, window, cx);
                pane.session_revision == revision
            });
            if !matches!(sent, Ok(true)) {
                break;
            }
        }
    }

    fn install(
        &mut self,
        opening: anyhow::Result<Result<Opening, PageError>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<async_channel::Receiver<Event>> {
        let opening = match opening {
            Ok(Ok(opening)) => opening,
            Ok(Err(error)) => {
                self.show_error(error, cx);
                return None;
            }
            Err(_) => {
                self.fail(Failure::Unavailable, cx);
                return None;
            }
        };
        let (tx, rx) = async_channel::unbounded();
        let mut events = Events::new(tx, &opening.config);
        let (browser, launch) = match &opening.config {
            Config::Preview(_) => {
                self.fail(Failure::Unavailable, cx);
                return None;
            }
            Config::Browser(proxy) => {
                let profile = cx.default_global::<Profiles>().get(&proxy.profile);
                let proxy = Rc::new(proxy.clone());
                if self.popup_handler.is_some() {
                    events.enable_popups(proxy.clone(), profile.clone());
                }
                (Some((proxy, profile)), None)
            }
            Config::Plugin { launch, .. } => (None, Some(launch.url.clone())),
        };
        let Ok(view) = WebView::new(&opening.config, events, window, cx) else {
            self.fail(Failure::Unavailable, cx);
            return None;
        };
        if let Some(restored) = opening.restored {
            self.page.url = restored;
            self.update_address(window, cx);
        }
        self.session = Some(Session {
            opener_id: None,
            host: Rc::new(window.window_handle()),
            view: Rc::new(view),
            browser,
            launch,
            loaded_cookies: 0,
        });
        cx.notify();
        Some(rx)
    }

    pub fn move_to_window(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.host == window.window_handle() {
            return;
        }
        self.host = window.window_handle();
        #[cfg(target_os = "linux")]
        self.track_page_input(window, cx);
        let Some(session) = self.session.as_mut() else {
            return;
        };
        if session.view.reparent(window, cx).is_err() {
            if session.opener_id.is_some() {
                self.detach();
                self.fail(Failure::Unavailable, cx);
            } else {
                self.start(Start::Load, window, cx);
            }
            return;
        }
        session.host = Rc::new(window.window_handle());
        cx.notify();
    }

    fn loaded_cookies(&mut self, result: anyhow::Result<u64>, cx: &mut Context<Self>) -> bool {
        let Some(session) = &mut self.session else {
            return false;
        };
        let Ok(generation) = result else {
            self.detach();
            self.show_error(
                PageError {
                    title: "Couldn’t Open Page",
                    detail:
                        "Couldn’t synchronize browser state. Check the connection and try again."
                            .into(),
                },
                cx,
            );
            return false;
        };
        session.loaded_cookies = generation;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::FutureExt;

    #[test]
    fn only_resuming_a_public_pane_can_override_the_requested_first_location() {
        let page = Url::parse("https://example.test/open").unwrap();
        assert!(Start::Restore.restores(&page));
        assert!(!Start::Load.restores(&page));
        assert!(!Start::Renew.restores(&page));
        assert!(!Start::Restore.restores(&page.join("?code=login").unwrap()));
    }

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
