use std::{rc::Rc, time::Duration};

use desktop_ui::run_in;
use futures_util::future::join_all;
use gpui::{Context, Window};

use super::{Entry, Page, Peers, ProjectPicker, location::Options};
use crate::{
    PickerTarget, ProjectEvent, catalog::Catalog, routes::Route, setup::Draft, widgets::focus,
};

const PEER_TIMEOUT: Duration = Duration::from_secs(8);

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
        self.error = Some("A machine is no longer available. Reopen the project picker.".into());
        window.focus(&self.opening_focus, cx);
        cx.emit(ProjectEvent::Close);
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
            window.focus(&self.opening_focus, cx);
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
        if let Entry::PendingLocation(missing) = &self.entry {
            self.show_location(Options::pending(missing.clone()), window, cx);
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
        match &self.entry {
            Entry::Menu(PickerTarget::RunLocation(selection)) => {
                match Draft::for_selection(&self.catalog, selection) {
                    Ok(draft) => self.use_project(draft, window, cx),
                    Err(err) => self.error = Some(err.to_string()),
                }
            }
            Entry::AddProject { .. } => {}
            Entry::Checkout(missing) => {
                if self
                    .catalog
                    .checkout(&missing.machine_id, &missing.repo_key)
                    .is_some()
                {
                    self.present_checkout(window, cx);
                } else {
                    self.load_peers(window, cx);
                }
            }
            _ => {
                self.reindex(cx);
                if matches!(self.page, Page::Projects) {
                    self.load_peers(window, cx);
                }
            }
        }
    }

    pub(super) fn load_peers(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.loading.is_some() || !matches!(self.peers, Peers::Unloaded) || self.error.is_some()
        {
            return;
        }
        let peers = self.routes.peers();
        if peers.is_empty() {
            self.present_checkout(window, cx);
            return;
        }
        let ordered = self.entry.shows_projects();
        let task = run_in(
            window,
            cx,
            async move { Ok(join_all(peers.into_iter().map(|peer| load_peer(peer, ordered))).await) },
            |this, results, window, cx| {
                let results = match results {
                    Ok(results) => results,
                    Err(err) => {
                        this.peers = Peers::Unloaded;
                        this.error = Some(err.to_string());
                        return;
                    }
                };
                this.peers = Peers::Loaded {
                    partial: results.iter().any(Option::is_none),
                };
                let catalog = Rc::make_mut(&mut this.catalog);
                for (peer, result) in results.into_iter().flatten() {
                    if peer.live()
                        && let Some(id) = &peer.id
                    {
                        catalog.include_peer(id, result);
                    }
                }
                if this.entry.shows_projects() {
                    this.reindex(cx);
                } else {
                    this.present_checkout(window, cx);
                }
            },
        );
        self.peers = Peers::Loading { _task: task };
    }
}

async fn load_peer(route: Route, ordered: bool) -> Option<(Route, Catalog)> {
    let catalog = tokio::time::timeout(PEER_TIMEOUT, Catalog::load_route(&route, ordered))
        .await
        .ok()?
        .ok()?;
    Some((route, catalog))
}
