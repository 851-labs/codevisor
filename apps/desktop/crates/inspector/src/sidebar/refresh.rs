use super::{Gallery, Inspector, InspectorEvent, LightboxOpen, Tab};
use desktop_core::ConnectionId;
use gpui::{AppContext, Context, Entity, Window};
use std::time::Duration;

const EVENT_BATCH: Duration = Duration::from_millis(250);

pub(super) struct GalleryPanel {
    pub(super) view: Entity<Gallery>,
    refresh: Refresh,
}

#[derive(Default)]
enum Refresh {
    #[default]
    Idle,
    Requested,
    Queued,
}

impl Refresh {
    fn request(&mut self) -> bool {
        if matches!(self, Self::Idle) {
            *self = Self::Requested;
            true
        } else {
            *self = Self::Queued;
            false
        }
    }

    fn notified(&mut self) -> bool {
        matches!(std::mem::take(self), Self::Queued)
    }
}

impl Inspector {
    pub fn set_can_open_in_tab(&mut self, enabled: bool, cx: &mut Context<Self>) {
        if self.can_open_in_tab == enabled {
            return;
        }
        self.can_open_in_tab = enabled;
        for gallery in self.galleries.values() {
            gallery
                .view
                .update(cx, |view, cx| view.set_can_open_in_tab(enabled, cx));
        }
    }

    pub fn dismiss_lightbox(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(media) = self.galleries.get(&Tab::Media) {
            let tab_focused = self.focus.is_focused(window);
            media.view.update(cx, |view, cx| view.dismiss(window, cx));
            if tab_focused && !self.focus.is_focused(window) {
                self.focus.focus(window, cx);
            }
        }
    }

    pub(super) fn create_gallery(&mut self, tab: Tab, window: &mut Window, cx: &mut Context<Self>) {
        let gallery = cx.new(|cx| {
            let mut view = Gallery::new(
                self.clients.workspace.clone(),
                self.workspace_id.clone(),
                tab == Tab::Media,
                cx,
            );
            view.set_can_open_in_tab(self.can_open_in_tab, cx);
            view
        });
        cx.subscribe(&gallery, move |this, _, event: &InspectorEvent, cx| {
            if this.tab == tab {
                cx.emit(event.clone());
            }
        })
        .detach();
        if tab == Tab::Media {
            cx.subscribe_in(
                &gallery,
                window,
                |this, view, event: &LightboxOpen, window, cx| {
                    if event.0 && this.tab != Tab::Media {
                        view.update(cx, |gallery, cx| gallery.dismiss(window, cx));
                        return;
                    }
                    cx.emit(*event);
                },
            )
            .detach();
        }
        cx.observe(&gallery, move |this, _, cx| {
            if let Some(panel) = this.galleries.get_mut(&tab)
                && panel.refresh.notified()
                && this.tab == tab
            {
                this.refresh_gallery(cx);
            }
        })
        .detach();
        self.galleries.insert(
            tab,
            GalleryPanel {
                view: gallery,
                refresh: Refresh::Requested,
            },
        );
    }

    pub(super) fn refresh_gallery(&mut self, cx: &mut Context<Self>) {
        if let Some(panel) = self.galleries.get_mut(&self.tab)
            && panel.refresh.request()
        {
            panel.view.update(cx, |view, cx| view.refresh(cx));
        }
    }

    pub fn workspace_changed(
        &mut self,
        connection: ConnectionId,
        workspace_id: &str,
        cx: &mut Context<Self>,
    ) {
        let tab = self.tab;
        if !tab.refreshes_on_activity(
            self.clients.workspace.connection_id(),
            &self.workspace_id,
            connection,
            workspace_id,
        ) || self.gallery_refresh.is_some()
        {
            return;
        }
        if tab == Tab::Files {
            self.files_changed = true;
            return;
        }
        let batch = cx.background_executor().timer(EVENT_BATCH);
        self.gallery_refresh = Some(cx.spawn(async move |weak, cx| {
            batch.await;
            let _ = weak.update(cx, |this, cx| {
                this.gallery_refresh = None;
                if this.tab == tab {
                    this.refresh_gallery(cx);
                }
            });
        }));
    }
}

impl Tab {
    fn refreshes_on_activity(
        self,
        owner: ConnectionId,
        workspace: &str,
        source: ConnectionId,
        changed: &str,
    ) -> bool {
        matches!(self, Self::Links | Self::Media | Self::Files)
            && owner == source
            && !workspace.trim().is_empty()
            && workspace.eq_ignore_ascii_case(changed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use desktop_core::Client;

    #[test]
    fn events_during_initial_load_and_refresh_schedule_one_follow_up_per_batch() {
        let mut refresh = Refresh::Requested;
        for _ in 0..2 {
            assert!(!refresh.request());
            assert!(!refresh.request());
            assert!(refresh.notified());
            assert!(refresh.request());
        }
        assert!(!refresh.notified());
        assert!(!refresh.notified());
        assert!(refresh.request());
    }

    #[test]
    fn only_visible_files_and_galleries_follow_their_workspace_connection() {
        let client = || {
            Client::new("http://127.0.0.1:9101", None)
                .unwrap()
                .connection_id()
        };
        let owner = client();
        let peer = client();
        for tab in [Tab::Media, Tab::Links, Tab::Files] {
            assert!(tab.refreshes_on_activity(owner, "abc", owner, "ABC"));
            assert!(!tab.refreshes_on_activity(owner, "abc", owner, "other"));
            assert!(!tab.refreshes_on_activity(owner, "abc", peer, "abc"));
            assert!(!tab.refreshes_on_activity(owner, "", owner, ""));
        }
        for tab in [Tab::Info, Tab::Harness, Tab::Machine] {
            assert!(!tab.refreshes_on_activity(owner, "abc", owner, "abc"));
        }
    }
}
