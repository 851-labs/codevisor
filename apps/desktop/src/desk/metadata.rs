use super::{Content, Desk, Pane};
use desktop_browser::BrowserLink;
use desktop_ui::run;
use gpui::{Context, Task};
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct Writes(HashMap<String, Pending>);

#[derive(Default)]
struct Latest {
    sent: String,
    queued: Option<String>,
}

impl Latest {
    fn enqueue(&mut self, update: String) {
        self.queued = (self.sent != update).then_some(update);
    }
}

struct Pending {
    source: Pane,
    writer: Latest,
    _task: Task<()>,
}

impl Writes {
    pub(super) fn retain(&mut self, views: &HashMap<String, Content>) {
        self.0.retain(|id, pending| {
            views
                .get(id)
                .is_some_and(|content| content.matches(&pending.source))
        });
    }
}

fn is_browser(pane: &Pane) -> bool {
    pane.pane_type == "browser" && pane.provider_id == "codevisor"
}

fn supported(pane: &Pane) -> bool {
    is_browser(pane)
        || cfg!(feature = "screen")
            && pane.provider_id == "codevisor"
            && matches!(pane.pane_type.as_str(), "screen-sharing" | "simulator")
}

fn same_resource(a: &Pane, b: &Pane) -> bool {
    a.id == b.id
        && a.pane_type == b.pane_type
        && a.provider_id == b.provider_id
        && a.workspace_id == b.workspace_id
        && a.resource_id == b.resource_id
        && a.resource_kind == b.resource_kind
        && a.resource_server_id == b.resource_server_id
}

impl Desk {
    #[cfg(feature = "screen")]
    pub(super) fn apply_screen_metadata(&self, cx: &mut Context<Self>) {
        for (id, content) in &self.views {
            if let Content::Screen(_, view) = content
                && !self.metadata.0.contains_key(id)
                && let Some(pane) = self.nav.pane(id)
            {
                view.update(cx, |screen, cx| {
                    screen.apply_metadata(pane.metadata.as_deref(), cx)
                });
            }
        }
    }

    pub(super) fn save_page(
        &mut self,
        id: &str,
        page: &str,
        reference: Option<&str>,
        cx: &mut Context<Self>,
    ) {
        let Some(link) = BrowserLink::parse(page) else {
            return;
        };
        let Some(update) = link.metadata(reference) else {
            return;
        };
        if reference.is_none()
            && !self.metadata.0.contains_key(id)
            && self.nav.pane(id).and_then(Pane::url).as_deref() == Some(page)
        {
            return;
        }
        if self.nav.pane(id).is_some_and(is_browser) {
            self.write_metadata(id, update, cx);
        }
    }

    pub(super) fn write_metadata(&mut self, id: &str, update: String, cx: &mut Context<Self>) {
        let Some(pane) = self.nav.pane(id).filter(|p| supported(p)) else {
            return;
        };
        if let Some(active) = self.metadata.0.get_mut(id) {
            active.writer.enqueue(update);
            return;
        }
        cx.notify();
        if pane.metadata.as_deref() == Some(&update) {
            return;
        }
        let endpoint = super::documents::pane_endpoint(&pane.workspace_id, id);
        let body = serde_json::json!({"metadata": update});
        let client = self.client.clone();
        let key = id.to_owned();
        let task = run(
            cx,
            async move { client.patch::<Pane>(&endpoint, &body).await },
            move |desk, result, cx| {
                let Some(pending) = desk.metadata.0.remove(&key) else {
                    return;
                };
                if let Err(error) = &result
                    && pending.writer.queued.is_none()
                {
                    desk.notice = Some(format!("Could not save tab settings. {error}"));
                }
                if let Ok(saved) = result
                    && saved.id == key
                    && same_resource(&pending.source, &saved)
                    && let Some(current) = desk.nav.panes.iter_mut().find(|p| p.id == key)
                    && same_resource(&saved, current)
                    && saved.revision >= current.revision
                {
                    *current = saved;
                }
                if let Some(next) = pending.writer.queued
                    && desk
                        .nav
                        .pane(&key)
                        .is_some_and(|pane| same_resource(&pending.source, pane))
                {
                    desk.write_metadata(&key, next, cx);
                }
                #[cfg(feature = "screen")]
                desk.apply_screen_metadata(cx);
                cx.notify();
            },
        );
        self.metadata.0.insert(
            id.to_owned(),
            Pending {
                source: pane.clone(),
                writer: Latest {
                    sent: update,
                    queued: None,
                },
                _task: task,
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_favicon_followed_by_navigation_cannot_roll_back_the_newer_page() {
        let first = BrowserLink::parse("https://one.example/").unwrap();
        let second = BrowserLink::parse("https://two.example/").unwrap();
        let mut writer = Latest {
            sent: first.metadata(None).unwrap(),
            queued: None,
        };
        writer.enqueue(first.metadata(Some(&"a".repeat(64))).unwrap());
        writer.enqueue(second.metadata(None).unwrap());
        assert_eq!(writer.queued, second.metadata(None));
        writer.enqueue(first.metadata(None).unwrap());
        assert!(writer.queued.is_none());
    }
}
