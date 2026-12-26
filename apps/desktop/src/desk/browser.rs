mod apps;
mod popups;
mod press;
pub(super) use popups::Opening;
mod windows;

use super::{
    Desk, Direction,
    panes::Content,
    workspace::{Placement, Tab},
};
use desktop_browser::{
    BrowserEvent, BrowserLink, BrowserLinkDestination as Destination, BrowserPane, BrowserRoute,
};
use desktop_core::navigation::Pane;
use gpui::{Context, Entity, Window, prelude::*};
use std::collections::HashMap;
use uuid::Uuid;

pub(super) struct Tabs {
    presses: press::Presses,
    apps: apps::AppTabs,
    windows: windows::Windows,
    pending: HashMap<String, desktop_browser::BrowserPopup>,
    pub(super) labels: desktop_browser::TabLabels,
    pub(super) icons: Entity<desktop_browser::TabIcons>,
}

impl Tabs {
    pub(super) fn new(
        browser: &desktop_browser::BrowserProfile,
        client: &desktop_core::Client,
        cx: &mut Context<Desk>,
    ) -> Self {
        let icons = cx.new(|_| desktop_browser::TabIcons::new(client.clone()));
        cx.observe(&icons, |_, _, cx| {
            cx.emit(super::fleet::PeerUpdate::Sidebar);
            cx.notify();
        })
        .detach();
        let labels = browser.observe_tab_labels(cx, |desk, labels, cx| {
            desk.browser_tabs.labels = labels;
            cx.notify();
        });
        Self {
            icons,
            labels,
            presses: Default::default(),
            apps: Default::default(),
            windows: Default::default(),
            pending: HashMap::new(),
        }
    }

    pub(super) fn retain(&mut self, views: &HashMap<String, Content>) {
        self.windows.retain(views);
    }

    pub(super) fn return_visible(
        &mut self,
        visible: &[Pane],
        views: &HashMap<String, Content>,
        window: &mut Window,
        cx: &mut Context<Desk>,
    ) {
        self.windows.return_visible(visible, views, window, cx);
    }
}

impl Desk {
    pub(super) fn attach_browser(
        &self,
        pane: &Pane,
        opening: Option<Opening>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<Entity<BrowserPane>> {
        if self.browser_tabs.pending.contains_key(&pane.id) {
            return None;
        }
        let client = self.browser_client(pane)?;
        let cwd = self
            .nav
            .workspace(&pane.workspace_id)
            .and_then(|ws| self.nav.directory(ws, Some(pane)))
            .map(str::to_owned);
        let owner = cx.weak_entity();
        let host = window.window_handle();
        let id = pane.id.clone();
        let view = cx.new(|cx| {
            let browser = if pane.provider_id != "codevisor" {
                BrowserPane::plugin_tab(client, pane, cwd, window, cx)
            } else if let Some(Opening::Popup(child)) = opening {
                BrowserPane::adopt_popup(client, id.clone(), child, window, cx)
            } else if let Some(Opening::Link(link)) = opening {
                BrowserPane::new_tab(
                    client,
                    id.clone(),
                    Some(link.into_address()),
                    self.browser.clone(),
                    window,
                    cx,
                )
            } else {
                BrowserPane::browser_tab(client, pane, self.browser.clone(), window, cx)
            };
            let key = cx.entity_id();
            let browser = if pane.provider_id == "codevisor" {
                let opener = owner.clone();
                browser.on_popup(move |child, destination, _, cx| {
                    let opener = opener.clone();
                    cx.defer(move |cx| {
                        let _ = host.update(cx, |_, w, cx| {
                            let _ = opener.update(cx, |desk, cx| {
                                desk.open_popup(key, child, destination, w, cx)
                            });
                        });
                    });
                })
            } else {
                browser
            };
            browser.on_browser_route(move |route, window, cx| {
                let forward = |window: &mut Window, cx: &mut gpui::App| {
                    owner
                        .update(cx, |desk, cx| {
                            if !desk.is_browser(&id, key) {
                                return false;
                            }
                            desk.browser_route(&id, route, window, cx)
                        })
                        .unwrap_or(false)
                };
                if window.window_handle() == host {
                    forward(window, cx)
                } else {
                    host.update(cx, |_, w, cx| forward(w, cx)).unwrap_or(false)
                }
            })
        });
        let id = pane.id.clone();
        let tracked = id.clone();
        cx.observe(&view, move |desk, view, cx| {
            if desk.current().is_some_and(|pane| pane.id == tracked)
                && desk.is_browser(&tracked, view.entity_id())
            {
                cx.notify();
            }
        })
        .detach();
        cx.subscribe_in(
            &view,
            window,
            move |desk, source, event: &BrowserEvent, w, cx| {
                if !desk.is_browser(&id, source.entity_id()) {
                    return;
                }
                match event {
                    BrowserEvent::PagePressed { host, at } => {
                        desk.page_pressed(&id, *host, *at, w, cx)
                    }
                    BrowserEvent::NewTab(url) => {
                        desk.open_browser_link(&id, url, Destination::ForegroundTab, w, cx)
                    }
                    BrowserEvent::OpenSession(session) => desk.pick_session(session, w, cx),
                    BrowserEvent::Title(title) => {
                        desk.browser_tabs.windows.set_title(&id, title, cx);
                        desk.live_title(&id, title.clone(), w, cx);
                    }
                    BrowserEvent::Navigate(page) => desk.save_page(&id, page, None, cx),
                }
            },
        )
        .detach();
        Some(view)
    }

    fn is_browser(&self, id: &str, key: gpui::EntityId) -> bool {
        matches!(self.views.get(id), Some(Content::Browser(_, view)) if view.entity_id() == key)
    }

    fn browser_route(
        &mut self,
        id: &str,
        route: &BrowserRoute,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        match route {
            BrowserRoute::OpenLink { url, destination } => {
                self.open_browser_link(id, url, *destination, window, cx);
            }
            BrowserRoute::Close => self.close_browser(id, window, cx),
            BrowserRoute::Favicon { page, reference } => {
                self.save_page(id, page, Some(reference), cx)
            }
            BrowserRoute::SignInReturn => {
                self.refresh();
                window.activate_window();
            }
            BrowserRoute::PluginSettings(target) => {
                let Some(pane) = self.nav.pane(id) else {
                    return false;
                };
                if !self
                    .browser_client(pane)
                    .is_some_and(|client| target.matches_tab(&client, pane))
                {
                    return false;
                }
                return self.show_plugin_settings(target, window, cx);
            }
            BrowserRoute::PluginMessage { .. } | BrowserRoute::PluginDisplay { .. } => {
                return self.plugin_route(id, route, window, cx);
            }
            BrowserRoute::DeveloperTools => return false,
        }
        true
    }

    fn close_browser(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(pane) = self.nav.pane(id).cloned()
            && matches!(self.views.get(id), Some(Content::Browser(_, _)))
        {
            self.request_close(vec![pane], window, cx);
        }
    }

    pub(super) fn open_browser_link(
        &mut self,
        id: &str,
        url: &str,
        destination: Destination,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(link) = BrowserLink::parse(url) else {
            return;
        };
        let Some(ws) = self
            .nav
            .pane(id)
            .and_then(|pane| self.nav.workspace(&pane.workspace_id))
            .filter(|ws| !ws.is_archived)
        else {
            return;
        };
        if self.client.is_runner() {
            cx.open_url(&link.into_address());
            return;
        }
        let placement = placement(destination, id, self.state.layouts.get(&ws.id));
        self.upsert(
            ws.id.clone(),
            Uuid::new_v4().to_string(),
            Tab::browser(Some(link)),
            placement,
            window,
            cx,
        );
    }
}

fn placement(
    destination: Destination,
    source: &str,
    layout: Option<&crate::layout::Layout>,
) -> Placement {
    match destination {
        Destination::Window => Placement::Window,
        Destination::BackgroundTab => Placement::Background,
        Destination::ForegroundTab => Placement::Focus(None),
        Destination::SplitRight if layout.is_some_and(|l| !l.is_floating(source)) => {
            Placement::Focus(Some((source.to_owned(), Direction::Right)))
        }
        Destination::SplitRight => Placement::Focus(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::Layout;

    #[test]
    fn browser_links_respect_the_originating_split_and_never_split_a_floating_card() {
        let mut layout = Layout::default();
        layout.reconcile(["browser", "other"]);
        layout.group("browser", "other", Direction::Left);
        layout.select("other");
        assert!(
            matches!(placement(Destination::SplitRight, "browser", Some(&layout)),
            Placement::Focus(Some((id, Direction::Right))) if id == "browser")
        );
        assert!(layout.float("browser"));
        assert!(matches!(
            placement(Destination::SplitRight, "browser", Some(&layout)),
            Placement::Focus(None)
        ));
        assert!(matches!(
            placement(Destination::BackgroundTab, "browser", None),
            Placement::Background
        ));
        assert!(matches!(
            placement(Destination::Window, "browser", None),
            Placement::Window
        ));
    }

    #[test]
    fn private_url_never_goes_into_the_workspace_pane_request() {
        let url = "https://example.org/auth?access_token=local-only";
        let tab = Tab::browser(BrowserLink::parse(url));
        let body = tab.body();
        assert!(body.get("metadata").is_none());
        assert!(!body.to_string().contains("local-only"));
    }
}
