use crate::{BrowserPane, Phase, location, platform::Query};
use gpui::{Context, Task, Window};
use serde::Deserialize;
use url::Url;

#[derive(Default)]
pub(crate) struct Document {
    revision: u64,
    discovering: bool,
    pub media: Media,
    pub favicon: Option<Task<()>>,
    pub restore: Option<Task<()>>,
}

#[derive(Default, Deserialize, PartialEq, Eq)]
pub(crate) struct Media {
    pub playing: bool,
    pub video: bool,
    pub pip: bool,
}

#[derive(Deserialize)]
pub(crate) struct Snapshot {
    pub page: String,
    pub icons: Option<Vec<String>>,
    media: Media,
}

impl Document {
    pub fn clear_icons(&mut self) {
        self.discovering = false;
        self.favicon = None;
        self.restore = None;
    }

    pub fn reset(&mut self) {
        self.revision = self.revision.wrapping_add(1);
        self.discovering = false;
        self.media = Media::default();
        self.favicon = None;
    }

    fn accept(
        &mut self,
        revision: u64,
        current: &Url,
        snapshot: Snapshot,
    ) -> (bool, Option<Vec<String>>) {
        if self.revision != revision || location::document(&snapshot.page).as_ref() != Some(current)
        {
            return (false, None);
        }
        let changed = self.media != snapshot.media;
        self.media = snapshot.media;
        let icons = snapshot
            .icons
            .filter(|_| self.discovering && location::shareable(current));
        if icons.is_some() {
            self.discovering = false;
        }
        (changed, icons)
    }
}

impl BrowserPane {
    pub fn playing_media(&self) -> bool {
        self.controls
            .as_ref()
            .is_some_and(|c| c.document.media.playing || c.document.media.pip)
    }

    pub(super) fn inspect_document(&mut self, discover: bool, toggle: bool) {
        if !matches!(self.phase, Phase::Showing) || self.page.loading {
            return;
        }
        let (Some(c), Some(session)) = (&mut self.controls, &self.session) else {
            return;
        };
        let discover = discover && location::shareable(&self.page.url);
        c.document.discovering |= discover;
        let script = format!("({})({discover},{toggle})", include_str!("document.js"));
        session
            .view
            .evaluate(Query::Document, c.document.revision, &script);
    }

    pub(super) fn document_result(
        &mut self,
        revision: u64,
        state: Snapshot,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !matches!(self.phase, Phase::Showing) || self.page.loading {
            return;
        }
        let Some(c) = &mut self.controls else { return };
        let (changed, icons) = c.document.accept(revision, &self.page.url, state);
        if let Some(icons) = icons {
            self.refresh_favicon(icons, window, cx);
        }
        if changed {
            cx.notify();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_results_are_scoped_to_the_current_document_and_history_clear() {
        let current = Url::parse("http://localhost:4321/video").unwrap();
        let state = || Snapshot {
            page: "http://proxy.localhost:4321/video".into(),
            icons: Some(vec!["/icon".into()]),
            media: Media {
                playing: true,
                ..Default::default()
            },
        };
        let mut document = Document {
            discovering: true,
            ..Default::default()
        };
        let other = current.join("/other").unwrap();
        assert_eq!(document.accept(0, &other, state()), (false, None));
        assert_eq!(
            document.accept(0, &current, state()),
            (true, Some(vec!["/icon".into()]))
        );
        assert_eq!(document.accept(0, &current, state()), (false, None));
        document.reset();
        document.discovering = true;
        assert_eq!(document.accept(0, &current, state()), (false, None));
        assert!(!document.media.playing);
        document.clear_icons();
        assert_eq!(document.accept(1, &current, state()), (true, None));
    }
}
