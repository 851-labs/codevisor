use super::{Saved, network, valid_reference};
use crate::location;
use desktop_core::{
    Client,
    navigation::{Navigation, Pane},
};
use gpui::{Context, Image, Task};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

const LIMIT: usize = 32;
const CONCURRENT: usize = 3;

pub struct TabIcons {
    client: Client,
    wanted: HashSet<String>,
    loading: HashMap<String, Task<()>>,
    loaded: HashMap<String, Option<Arc<Image>>>,
}

impl TabIcons {
    pub fn new(client: Client) -> Self {
        Self {
            client,
            wanted: HashSet::new(),
            loading: HashMap::new(),
            loaded: HashMap::new(),
        }
    }

    pub fn refresh(&mut self, nav: &Navigation, snapshot: bool, cx: &mut Context<Self>) {
        let Some(server) = self.client.verified_server_id() else {
            return;
        };
        if self.client.is_runner() {
            return;
        }
        self.wanted = references(nav, server);
        self.loading.retain(|key, _| self.wanted.contains(key));
        self.loaded
            .retain(|key, icon| self.wanted.contains(key) && (!snapshot || icon.is_some()));
        self.start(cx);
    }

    fn start(&mut self, cx: &mut Context<Self>) {
        for key in &self.wanted {
            if self.loading.len() >= CONCURRENT {
                break;
            }
            if self.loading.contains_key(key) || self.loaded.contains_key(key) {
                continue;
            }
            let client = self.client.clone();
            let request = key.clone();
            let reply = key.clone();
            let task = desktop_ui::run(
                cx,
                async move {
                    Ok(network::restore(&client, &request)
                        .await
                        .map(|icon| icon.image))
                },
                move |icons, result, cx| {
                    icons.loading.remove(&reply);
                    if icons.wanted.contains(&reply) {
                        icons.loaded.insert(reply, result.ok().flatten());
                    }
                    icons.start(cx);
                },
            );
            self.loading.insert(key.clone(), task);
        }
    }

    pub fn icon(&self, pane: &Pane) -> Option<Arc<Image>> {
        let key = reference(pane, self.client.verified_server_id()?)?;
        self.loaded.get(&key)?.clone()
    }
}

fn references(nav: &Navigation, server: &str) -> HashSet<String> {
    let mut wanted = HashSet::new();
    let mut panes = nav
        .panes
        .iter()
        .filter(|pane| pane.pane_type == "browser")
        .peekable();
    if panes.peek().is_none() {
        return wanted;
    }
    let active: HashSet<_> = nav
        .workspaces
        .iter()
        .filter(|w| !w.is_archived && w.server_id == server)
        .map(|w| &w.id)
        .collect();
    for pane in panes {
        if active.contains(&pane.workspace_id)
            && let Some(key) = reference(pane, server)
        {
            wanted.insert(key);
            if wanted.len() == LIMIT {
                break;
            }
        }
    }
    wanted
}

fn reference(pane: &Pane, server: &str) -> Option<String> {
    if pane.provider_id != "codevisor"
        || pane.pane_type != "browser"
        || pane
            .resource_server_id
            .as_deref()
            .is_some_and(|id| id != server)
    {
        return None;
    }
    let saved: Saved = serde_json::from_str(pane.metadata.as_deref()?).ok()?;
    (valid_reference(&saved.favicon)
        && location::document(&saved.url).is_some_and(|url| location::shareable(&url)))
    .then_some(saved.favicon)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn page(id: u32, url: &str, reference: &str) -> Pane {
        serde_json::from_value(json!({
            "id": id.to_string(), "workspaceId": "w", "paneType": "browser",
            "providerId": "codevisor", "title": "Browser", "revision": 1, "createdAt": "now",
            "metadata": json!({"url": url, "favicon": reference}).to_string()
        }))
        .unwrap()
    }

    #[test]
    fn browser_sidebar_uses_only_local_shareable_page_references() {
        let key = "a".repeat(64);
        let url = "https://example.org/doc";
        let valid = page(1, url, &key);
        assert_eq!(reference(&valid, "m"), Some(key.clone()));
        for invalid in [
            page(1, url, "../missing"),
            page(1, "https://example.org/?access_token=secret", &key),
            page(1, "file:///tmp/icon.png", &key),
            Pane {
                resource_server_id: Some("other".into()),
                ..valid.clone()
            },
            Pane {
                provider_id: "plugin-app".into(),
                ..valid.clone()
            },
            Pane {
                pane_type: "terminal".into(),
                ..valid
            },
        ] {
            assert!(reference(&invalid, "m").is_none());
        }
    }

    #[test]
    fn browser_sidebar_coalesces_shared_icons_and_limits_unique_requests() {
        let mut nav = Navigation::default();
        nav.workspaces.push(
            serde_json::from_value(json!({
                "id": "w", "serverId": "m", "name": "Project", "handle": "project",
                "projectId": "project", "createdAt": "now", "isArchived": false
            }))
            .unwrap(),
        );
        let url = "https://example.org";
        nav.panes = (0..10).map(|i| page(i, url, &"a".repeat(64))).collect();
        assert_eq!(references(&nav, "m").len(), 1);
        assert!(references(&nav, "other").is_empty());
        nav.panes
            .extend((10..100).map(|i| page(i, url, &format!("{i:064x}"))));
        assert_eq!(references(&nav, "m").len(), LIMIT);
        nav.workspaces[0].is_archived = true;
        assert!(references(&nav, "m").is_empty());
    }
}
