use super::{BrowserProfile, History, Recent};
use crate::{favicon::Icons, location};
use desktop_core::navigation::Pane;
use gpui::{Context, Image};
use std::{collections::HashMap, sync::Arc};

#[derive(Default)]
pub struct TabLabels(HashMap<String, Label>);

struct Label {
    title: String,
    icon: Option<Arc<Image>>,
}

impl BrowserProfile {
    pub fn observe_tab_labels<T: 'static>(
        &self,
        cx: &mut Context<T>,
        receive: impl Fn(&mut T, TabLabels, &mut Context<T>) + 'static,
    ) -> TabLabels {
        let history = self.history(cx);
        cx.observe(&history, move |owner, history, cx| {
            let labels = TabLabels::loaded(history.read(cx));
            receive(owner, labels, cx);
        })
        .detach();
        TabLabels::loaded(history.read(cx))
    }
}

impl TabLabels {
    fn loaded(history: &History) -> Self {
        Self::new(&history.recent, &history.icons)
    }

    fn new(recent: &Recent, icons: &Icons) -> Self {
        Self(
            recent
                .visits()
                .filter_map(|visit| {
                    let page = location::document(&visit.url).filter(location::shareable)?;
                    let label = Label {
                        title: visit.title.clone(),
                        icon: icons.image(&page),
                    };
                    Some((visit.url.clone(), label))
                })
                .collect(),
        )
    }

    fn get(&self, pane: &Pane) -> Option<&Label> {
        if pane.provider_id != "codevisor" || pane.pane_type != "browser" {
            return None;
        }
        self.0.get(&pane.url()?)
    }

    pub fn title(&self, pane: &Pane) -> Option<&str> {
        if pane.display_title() != "Browser" {
            return None;
        }
        Some(self.get(pane)?.title.as_str()).filter(|title| !title.is_empty())
    }

    pub fn icon(&self, pane: &Pane) -> Option<Arc<Image>> {
        self.get(pane)?.icon.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::navigation::Visit;
    use serde_json::json;

    fn tab(url: &str) -> Pane {
        serde_json::from_value(json!({"id":"p","workspaceId":"w","paneType":"browser",
            "providerId":"codevisor","title":"Browser","revision":1,"createdAt":"today",
            "metadata":json!({"url":url}).to_string()
        }))
        .unwrap()
    }

    #[test]
    fn idle_browser_tabs_use_exact_url_titles_without_overriding_custom_or_live_names() {
        let url = "https://example.org/one";
        let mut recent = Recent::default();
        recent.record(Visit {
            url: url.into(),
            title: "Page one".into(),
        });
        let labels = TabLabels::new(&recent, &Icons::default());
        let mut target = tab(url);
        assert_eq!(labels.title(&target), Some("Page one"));
        assert!(labels.title(&tab("https://example.org/two")).is_none());
        assert!(TabLabels::default().title(&target).is_none());
        target.live_title = Some("Fresh".into());
        assert!(labels.title(&target).is_none());
        target.live_title = None;
        target.title = "My custom tab".into();
        assert!(labels.title(&target).is_none());
        target.title = "Browser".into();
        target.provider_id = "plugin:example".into();
        assert!(labels.title(&target).is_none());
    }

    #[test]
    fn unshareable_addresses_do_not_contribute_titles_to_restored_tabs() {
        let url = "https://example.org/?access_token=secret";
        let mut recent = Recent::default();
        recent.record(Visit {
            url: url.into(),
            title: "Callback".into(),
        });
        assert!(
            TabLabels::new(&recent, &Icons::default())
                .title(&tab(url))
                .is_none()
        );
    }
}
