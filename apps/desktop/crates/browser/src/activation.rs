use crate::{
    BrowserPane, Phase, Session, location,
    navigation::Visit,
    platform::{self, Action, Query},
};
use desktop_core::background;
use gpui::{Context, Task};
use std::time::Duration;
use url::Url;

#[derive(Default)]
pub(crate) struct Activation {
    task: Option<Task<()>>,
    revision: u64,
    pending: Option<Refresh>,
}

struct Refresh {
    current: Url,
    target: Url,
    generation: u64,
}

impl Refresh {
    fn new(current: Url, restored: Option<Url>, loaded: u64, generation: u64) -> Option<Self> {
        let target = restored.unwrap_or_else(|| current.clone());
        if !location::shareable(&current)
            || !location::shareable(&target)
            || current == target && loaded == generation
        {
            return None;
        }
        Some(Self {
            current,
            target,
            generation,
        })
    }
}

impl Activation {
    pub fn cancel(&mut self) {
        self.task = None;
        self.pending = None;
        self.revision = self.revision.wrapping_add(1);
    }

    fn take(&mut self, revision: u64, idle: bool, current: &Url) -> Option<Refresh> {
        if revision != self.revision {
            return None;
        }
        self.pending
            .take()
            .filter(|update| idle && &update.current == current)
    }
}

impl BrowserPane {
    fn can_refresh(&self) -> bool {
        self.visibility.visible()
            && !self.covered
            && !self.page.loading
            && matches!(self.phase, Phase::Showing)
            && self.controls.as_ref().is_some_and(|c| !c.editing)
            && location::shareable(&self.page.url)
    }

    pub(super) fn activate(&mut self, hidden_for: Duration, cx: &mut Context<Self>) {
        self.activation.cancel();
        if !self.can_refresh() {
            return;
        }
        let Some(Session {
            view,
            browser: Some((_, profile)),
            loaded_cookies,
            ..
        }) = &self.session
        else {
            return;
        };
        let (view, profile, loaded) = (view.clone(), profile.clone(), *loaded_cookies);
        let (client, id) = (self.client.clone(), self.pane_id.clone());
        let current = self.page.url.clone();
        let prior = self.publication.clone();
        let revision = self.activation.revision;
        self.activation.task = Some(cx.spawn(async move |weak, cx| {
            if let Some(prior) = prior {
                prior.await;
            }
            let (generation, restored) = if hidden_for < Duration::from_secs(30) {
                (profile.generation().await, None)
            } else {
                let Ok(generation) = profile.synchronize(&view, &client).await else {
                    return;
                };
                let restored =
                    background(async move { Ok(Visit::restore(&client, &id).await) }).await;
                (generation, restored.ok().flatten())
            };
            let Some(refresh) = Refresh::new(current, restored, loaded, generation) else {
                return;
            };
            let _ = weak.update(cx, |pane, _| {
                if pane.can_refresh()
                    && pane.activation.revision == revision
                    && pane.page.url == refresh.current
                {
                    pane.activation.pending = Some(refresh);
                    view.evaluate(
                        Query::Activity,
                        revision,
                        concat!(include_str!("activity.js"), "(false)"),
                    );
                }
            });
        }));
    }

    pub(super) fn refresh_if_idle(&mut self, revision: u64, idle: bool) {
        let Some(refresh) = self.activation.take(revision, idle, &self.page.url) else {
            return;
        };
        if !self.can_refresh() {
            return;
        }
        let Some(session) = &mut self.session else {
            return;
        };
        session.loaded_cookies = refresh.generation;
        self.page.begin_loading();
        if refresh.target == refresh.current {
            session.view.perform(Action::Reload {
                bypass_cache: false,
            });
        } else {
            session.view.navigate(&platform::target(&refresh.target));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cookie_changes_refresh_the_same_page_and_an_updated_location_takes_precedence() {
        let page = Url::parse("https://example.test/").unwrap();
        assert!(Refresh::new(page.clone(), None, 1, 1).is_none());
        assert_eq!(Refresh::new(page.clone(), None, 1, 2).unwrap().target, page);
        let next = page.join("/updated").unwrap();
        assert_eq!(
            Refresh::new(page.clone(), Some(next.clone()), 1, 1)
                .unwrap()
                .target,
            next
        );
        let private = page.join("/?token=secret").unwrap();
        assert!(Refresh::new(private.clone(), Some(page.clone()), 1, 2).is_none());
        assert!(Refresh::new(page, Some(private), 1, 2).is_none());
    }

    #[test]
    fn late_or_busy_activity_results_do_not_refresh_a_newer_page() {
        let page = Url::parse("https://example.test/").unwrap();
        let refresh = || Refresh::new(page.clone(), None, 0, 1);
        let mut activation = Activation {
            pending: refresh(),
            ..Default::default()
        };
        activation.cancel();
        activation.pending = refresh();
        assert!(activation.take(0, true, &page).is_none());
        assert!(activation.take(1, true, &page).is_some());
        activation.pending = refresh();
        assert!(
            activation
                .take(1, true, &page.join("/next").unwrap())
                .is_none()
        );
        activation.pending = refresh();
        assert!(activation.take(1, false, &page).is_none());
        assert!(activation.take(1, true, &page).is_none());
    }
}
