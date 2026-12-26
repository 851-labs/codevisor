use std::{rc::Rc, time::Duration};

use desktop_ui::run_in;
use futures_util::future::join_all;
use gpui::{Context, Window};

use super::{Entry, Page, Peers, ProjectPicker, location::Options};
use crate::{
    PickerTarget, ProjectEvent, catalog::Catalog, routes::Route, setup::Draft, widgets::focus,
};

const PEER_TIMEOUT: Duration = Duration::from_secs(8);

impl Entry {
    fn disconnect_notice(&self) -> Option<&'static str> {
        match self {
            Self::Checkout(_) => Some(
                "A machine disconnected. Your draft was kept. Check any Git operation you started, then reconnect and reopen project setup.",
            ),
            Self::AddProject { .. } | Self::Combined => {
                Some("The machine disconnected. Reconnect and reopen the project picker.")
            }
            Self::Menu(_) | Self::PendingLocation(_) => None,
        }
    }

    fn needs_peers(&self, catalog: &Catalog) -> bool {
        match self {
            Self::Combined | Self::Menu(PickerTarget::Projects(_)) => true,
            Self::Menu(PickerTarget::RunLocation(selection)) => catalog
                .project(&selection.id)
                .is_some_and(|p| p.is_git() && p.repository().is_some() && p.machine().is_some()),
            Self::PendingLocation(missing) => !missing.repo_key.trim().is_empty(),
            Self::Checkout(missing) => matches!(
                catalog.checkout(&missing.machine_id, &missing.repo_key),
                Ok(None)
            ),
            Self::AddProject { .. } => false,
        }
    }
}

impl ProjectPicker {
    pub(super) fn busy(&self) -> bool {
        self.loading.is_some() || matches!(self.peers, Peers::Loading { .. })
    }

    pub(super) fn unavailable(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.loading = None;
        self.peers = Peers::Unloaded;
        self.routes.revoke();
        self.page = Page::Opening;
        self.catalog = Rc::default();
        self.reindex(cx);
        if !matches!(self.entry, Entry::Checkout(_)) {
            window.focus(&self.opening_focus, cx);
        }
        if let Some(message) = self.entry.disconnect_notice() {
            self.error = Some(message.to_owned());
        } else {
            cx.emit(ProjectEvent::Close);
        }
        cx.notify();
    }

    pub(super) fn reset(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.loading = None;
        self.peers = Peers::Unloaded;
        let add = matches!(self.page, Page::Add(_));
        self.catalog = Rc::default();
        self.reindex(cx);
        if self.entry.shows_projects() {
            self.page = Page::Projects;
            focus(&self.search, window, cx);
        } else {
            self.page = Page::Opening;
            if !matches!(self.entry, Entry::Checkout(_)) {
                window.focus(&self.opening_focus, cx);
            }
        }
        self.reload(window, cx);
        if let Entry::AddProject { added_id } = &mut self.entry {
            *added_id = None;
        }
        if add || matches!(self.entry, Entry::AddProject { .. }) {
            self.add(window, cx);
        }
    }

    pub(super) fn reload(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let target = self.routes.current.clone();
        if !target.live() || matches!(self.entry, Entry::Checkout(_)) && target.name.is_none() {
            return;
        }
        let ordered = self.entry.shows_projects();
        self.error = None;
        self.peers = Peers::Unloaded;
        let route = target.clone();
        self.loading = Some(run_in(
            window,
            cx,
            async move { Catalog::load_route(&target, ordered).await },
            move |this, result, window, cx| {
                if !route.same(&this.routes.current) || !route.live() {
                    return;
                }
                this.loading = None;
                match result {
                    Ok(catalog) => this.loaded(catalog, window, cx),
                    Err(err) => this.error = Some(err.to_string()),
                }
                if let Page::Add(add) = &this.page {
                    add.update(cx, |add, cx| {
                        let result = match &this.error {
                            Some(message) => Err(message.clone()),
                            None => Ok(this.catalog.clone()),
                        };
                        add.catalog_loaded(result, cx);
                    });
                }
            },
        ));
        cx.notify();
    }

    fn loaded(&mut self, catalog: Catalog, window: &mut Window, cx: &mut Context<Self>) {
        self.catalog = Rc::new(catalog);
        if self.entry.shows_projects() {
            self.reindex(cx);
            if !matches!(self.page, Page::Projects | Page::Preparing(_)) {
                return;
            }
        }
        self.load_peers(window, cx);
    }

    pub(super) fn load_peers(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.loading.is_some() || !matches!(self.peers, Peers::Unloaded) || self.error.is_some()
        {
            return;
        }
        let routes = self.routes.projects();
        if !self.entry.needs_peers(&self.catalog) || !routes.has_peers() {
            self.peers_ready(false, window, cx);
            return;
        }
        let ordered = self.entry.shows_projects();
        let task = run_in(
            window,
            cx,
            async move {
                let peers = routes.available().await?;
                Ok(join_all(peers.into_iter().map(|peer| load_peer(peer, ordered))).await)
            },
            |this, results, window, cx| {
                let catalog_failed = results
                    .as_ref()
                    .is_ok_and(|rows| rows.iter().any(Option::is_none));
                let partial = results.is_err() || catalog_failed;
                if catalog_failed
                    && matches!(
                        this.entry,
                        Entry::Menu(PickerTarget::RunLocation(_)) | Entry::PendingLocation(_)
                    )
                {
                    this.peers = Peers::Loaded { partial };
                    this.error =
                        Some("Couldn’t load projects on a connected machine. Try again.".into());
                    return;
                }
                let catalog = Rc::make_mut(&mut this.catalog);
                for (peer, result) in results.unwrap_or_default().into_iter().flatten() {
                    if peer.live()
                        && let Some(id) = &peer.id
                    {
                        catalog.include_peer(id, result);
                    }
                }
                this.peers_ready(partial, window, cx);
            },
        );
        self.peers = Peers::Loading { _task: task };
    }

    fn peers_ready(&mut self, partial: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.peers = Peers::Loaded { partial };
        match &self.entry {
            Entry::Menu(PickerTarget::RunLocation(selection)) => {
                match Draft::for_selection(&self.catalog, selection) {
                    Ok(draft) => self.show_location(Options::new(draft, true), window, cx),
                    Err(err) => self.error = Some(err.to_string()),
                }
            }
            Entry::PendingLocation(missing) => {
                let options = Options::pending(missing.clone(), &self.catalog);
                self.show_location(options, window, cx);
            }
            Entry::Checkout(_) => self.present_checkout(window, cx),
            Entry::AddProject { .. } => {}
            _ => {
                self.reindex(cx);
                if let Page::Preparing(draft) = &self.page {
                    self.use_project(*draft.clone(), window, cx);
                }
            }
        }
    }
}

async fn load_peer(route: Route, ordered: bool) -> Option<(Route, Catalog)> {
    let client = route.checked().ok()?;
    let mut catalog = tokio::time::timeout(
        PEER_TIMEOUT,
        Catalog::load_on(client, route.server_id(), ordered),
    )
    .await
    .ok()?
    .ok()?;
    route.checked().ok()?;
    catalog
        .projects
        .retain(|project| project.verified_checkout() || project.can_publish());
    Some((route, catalog))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{MissingCheckout, Selection};
    use serde_json::json;

    #[test]
    fn losing_a_machine_reports_interrupted_setup_but_closes_transient_menus() {
        let selection = MissingCheckout {
            machine_id: "linux".into(),
            repo_key: "server/team/app".into(),
            name: "App".into(),
            source: None,
            new_worktree: false,
        };
        assert!(
            Entry::Checkout(selection.clone())
                .disconnect_notice()
                .is_some()
        );
        assert!(
            Entry::AddProject { added_id: None }
                .disconnect_notice()
                .is_some()
        );
        assert!(Entry::Combined.disconnect_notice().is_some());
        assert!(
            Entry::PendingLocation(selection)
                .disconnect_notice()
                .is_none()
        );
        assert!(
            Entry::Menu(PickerTarget::Projects(None))
                .disconnect_notice()
                .is_none()
        );
    }

    #[test]
    fn both_run_location_menus_load_linked_projects_even_after_a_pending_checkout_appears() {
        let missing = MissingCheckout {
            machine_id: "mac".into(),
            source: None,
            repo_key: "server/team/app".into(),
            name: "App".into(),
            new_worktree: false,
        };
        let pending = Entry::PendingLocation(missing.clone());
        let checkout = Entry::Checkout(missing);
        let direct = Entry::Menu(PickerTarget::RunLocation(Selection {
            id: "app".into(),
            name: "App".into(),
            new_worktree: true,
        }));
        let mut catalog = Catalog::default();
        assert!(pending.needs_peers(&catalog));
        assert!(checkout.needs_peers(&catalog));
        assert!(!direct.needs_peers(&catalog));
        let mut project = json!({
            "id":"app", "name":"App", "createdAt":"2026-01-01",
            "locations":[{"id":"folder", "serverId":"mac", "projectId":"app",
                          "folderPath":"/src/app", "isGitRepository":true}]
        });
        catalog.adopt(&serde_json::from_value(project.clone()).unwrap());
        assert!(!direct.needs_peers(&catalog));
        project["repoKey"] = json!("server/team/app");
        catalog.adopt(&serde_json::from_value(project).unwrap());
        assert!(direct.needs_peers(&catalog));
        assert!(pending.needs_peers(&catalog));
        assert!(!checkout.needs_peers(&catalog));
        assert!(!Entry::AddProject { added_id: None }.needs_peers(&catalog));
    }
}
