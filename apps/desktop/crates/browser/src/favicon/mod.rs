mod image;
mod network;
mod tabs;
pub use tabs::TabIcons;

use crate::{BrowserPane, BrowserProfile, BrowserRoute, history::MAX_HISTORY, location};
use desktop_core::{Client, navigation::Pane};
use gpui::{App, Context, Image, Window};
pub(crate) use image::Icon;
use serde::Deserialize;
use std::{collections::VecDeque, sync::Arc};
use url::{Origin, Url};

#[derive(Default)]
pub(crate) struct Icons(VecDeque<(Origin, Icon)>);

impl Icons {
    fn get(&self, page: &Url) -> Option<&Icon> {
        if !location::shareable(page) {
            return None;
        }
        let origin = page.origin();
        self.0
            .iter()
            .find(|(key, _)| *key == origin)
            .map(|(_, icon)| icon)
    }

    pub fn image(&self, page: &Url) -> Option<Arc<Image>> {
        Some(self.get(page)?.image.clone())
    }

    pub fn restore(&mut self, page: &Url, bytes: &[u8]) {
        if location::shareable(page)
            && let Some(icon) = Icon::from_thumbnail(bytes)
        {
            self.store(page, icon);
        }
    }

    pub fn merge(&mut self, older: Self) {
        for (origin, icon) in older.0 {
            if self.0.len() >= MAX_HISTORY {
                break;
            }
            if !self.0.iter().any(|(key, _)| key == &origin) {
                self.0.push_back((origin, icon));
            }
        }
    }

    pub fn store(&mut self, page: &Url, icon: Icon) {
        let origin = page.origin();
        self.0.retain(|(key, _)| *key != origin);
        self.0.push_front((origin, icon));
        self.0.truncate(MAX_HISTORY);
    }
}

#[derive(Deserialize)]
struct Saved {
    url: String,
    favicon: String,
}

pub(crate) fn valid_reference(reference: &str) -> bool {
    network::path(reference).is_some()
}

impl Saved {
    fn for_page(&self, page: &Url) -> bool {
        location::shareable(page)
            && location::document(&self.url)
                .is_some_and(|saved| location::shareable(&saved) && saved.origin() == page.origin())
    }
}

impl BrowserPane {
    pub fn browser_tab(
        client: Client,
        pane: &Pane,
        profile: BrowserProfile,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut browser = Self::new_with_profile(
            client.clone(),
            pane.id.clone(),
            pane.url(),
            profile,
            window,
            cx,
        );
        if let Some(saved) = pane
            .metadata
            .as_deref()
            .and_then(|json| serde_json::from_str::<Saved>(json).ok())
            && saved.for_page(&browser.page.url)
            && let Some(c) = &mut browser.controls
            && c.history.read(cx).icons.get(&browser.page.url).is_none()
        {
            let reference = saved.favicon.clone();
            c.document.restore = Some(desktop_ui::run(
                cx,
                async move { Ok(network::restore(&client, &reference).await) },
                move |browser, result, cx| {
                    let Some(c) = &mut browser.controls else {
                        return;
                    };
                    if let Ok(Some(icon)) = result
                        && saved.for_page(&browser.page.url)
                        && c.history.read(cx).icons.get(&browser.page.url).is_none()
                    {
                        c.history.update(cx, |history, cx| {
                            history.icons.store(&browser.page.url, icon);
                            cx.notify();
                        });
                    }
                },
            ));
        }
        browser
    }

    pub fn favicon(&self, cx: &App) -> Option<Arc<Image>> {
        self.controls
            .as_ref()?
            .history
            .read(cx)
            .icons
            .image(&self.page.url)
    }

    pub(super) fn refresh_favicon(
        &mut self,
        declared: Vec<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let (Some(c), Some((proxy, _))) = (
            &mut self.controls,
            self.session.as_ref().and_then(|s| s.browser.as_ref()),
        ) else {
            return;
        };
        let Some(web) = proxy.web.clone() else { return };
        let share_with = self.handler.as_ref().map(|_| self.client.clone());
        let page = self.page.url.clone();
        let target = page.clone();
        let cached = c.history.read(cx).icons.get(&page).cloned();
        c.document.favicon = Some(desktop_ui::run_in(
            window,
            cx,
            async move { Ok(network::load(&web, &target, declared, cached, share_with.as_ref()).await) },
            move |browser, result, window, cx| {
                let Ok(Some(icon)) = result else { return };
                let Some(c) = &mut browser.controls else {
                    return;
                };
                if browser.page.url != page || browser.page.loading {
                    return;
                }
                let shared = icon.shared;
                let reference = icon.reference.clone();
                c.document.restore = None;
                c.history.update(cx, |history, cx| {
                    history.record_icon(&page, icon, cx);
                });
                if shared
                    && browser.handler.is_some()
                    && let Some(published) = browser.publication.clone()
                {
                    let route = BrowserRoute::Favicon {
                        page: page.into(),
                        reference,
                    };
                    c.document.favicon = Some(cx.spawn_in(window, async move |weak, cx| {
                        published.await;
                        let _ = weak.update_in(cx, |pane, window, cx| {
                            pane.route(route, window, cx);
                        });
                    }));
                }
            },
        ));
    }

    pub(crate) fn has_favicon(&self, page: &str, reference: &str, cx: &App) -> bool {
        self.page.url.as_str() == page
            && !self.page.loading
            && self
                .page
                .last_visit
                .as_ref()
                .is_some_and(|visit| visit.url == page)
            && self.controls.as_ref().is_some_and(|c| {
                c.history
                    .read(cx)
                    .icons
                    .get(&self.page.url)
                    .is_some_and(|icon| icon.shared && icon.reference == reference)
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_icons_only_follow_public_pages_with_the_same_origin() {
        let page = Url::parse("https://test.example/path").unwrap();
        let matches = |url: &str| {
            Saved {
                url: url.into(),
                favicon: "1".repeat(64),
            }
            .for_page(&page)
        };
        assert!(matches("https://test.example:443/other"));
        for url in [
            "https://test.example:8443",
            "https://other.example",
            "http://test.example",
            "https://test.example/?token=private",
            "about:blank",
        ] {
            assert!(!matches(url));
        }
    }

    #[test]
    fn a_cached_icon_never_crosses_origins_or_appears_on_private_addresses() {
        let mut icons = Icons::default();
        let page = Url::parse("https://test.example/path").unwrap();
        let mut png = std::io::Cursor::new(Vec::new());
        ::image::DynamicImage::new_rgba8(1, 1)
            .write_to(&mut png, ::image::ImageFormat::Png)
            .unwrap();
        let icon = Icon::from_site(png.get_ref()).unwrap();
        icons.store(&page, icon.clone());
        icons.store(&page.join("/second").unwrap(), icon);
        assert_eq!(icons.0.len(), 1);
        assert!(icons.image(&page).is_some());
        assert!(icons.image(&page.join("?code=private").unwrap()).is_none());
        assert!(
            icons
                .image(&page.join("//other.example").unwrap())
                .is_none()
        );
    }
}
