use super::{
    BotSidebar, Display, Profile, Server, Status, documents::Document, profile::Preferences,
    requests::Refresh,
};
use crate::conversation::{qualified, split_key};
use desktop_core::{Client, navigation::Machine};
use desktop_ui::run;
use gpui::{Context, Task};
use std::{mem, rc::Rc};

pub(super) enum Restore {
    Idle,
    Reading { _task: Task<()> },
    Waiting(Preferences),
}

impl Restore {
    pub fn pending(&self) -> bool {
        !matches!(self, Self::Idle)
    }

    fn take_ready(
        &mut self,
        display: &Display,
        visible: bool,
        settled: bool,
    ) -> Option<Preferences> {
        if !(display.window_selection || visible && settled) {
            return None;
        }
        if !matches!(self, Self::Waiting(_)) {
            return None;
        }
        match mem::replace(self, Self::Idle) {
            Self::Waiting(prefs) => Some(prefs),
            _ => None,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Availability {
    Loading,
    Empty,
    Unselected,
    Offline,
    Failed(String),
}

impl Availability {
    fn resolve(has_bots: bool, pending: bool, error: Option<&str>) -> Self {
        if has_bots {
            Self::Unselected
        } else if pending {
            Self::Loading
        } else if let Some(error) = error {
            Self::Failed(error.to_owned())
        } else {
            Self::Empty
        }
    }
}

impl BotSidebar {
    pub fn use_window_selection(&mut self, cx: &mut Context<Self>) {
        self.display.window_selection = true;
        cx.notify();
    }

    fn discovering(&self) -> bool {
        self.discovery.is_some() || self.initial.is_some() && self.load_error.is_none()
    }

    pub fn roster_pending(&self, machine_id: &str) -> bool {
        self.server(machine_id).is_some_and(|server| {
            server.status.roster_pending()
                || self
                    .saved
                    .iter()
                    .any(|list| list.waiting(&server.machine, &server.status))
        })
    }

    pub(crate) fn mount(
        &mut self,
        mount: gpui::WeakEntity<crate::BotsHome>,
        cx: &mut Context<Self>,
    ) {
        self.pending_open = None;
        if self.mount.replace(mount.clone()).is_some() {
            self.display.begin_mode();
            if !self.display.window_selection && self.profile.is_some() && !self.restore.pending() {
                self.restore = Restore::Waiting(self.display.preferences.clone());
            }
        }
        let weak = cx.weak_entity();
        cx.defer(move |cx| {
            if mount.upgrade().is_some() {
                let _ = weak.update(cx, |sidebar, cx| sidebar.finish_loading(true, cx));
            }
        });
    }

    pub fn set_routes(&mut self, routes: Vec<(Machine, Client)>, cx: &mut Context<Self>) {
        if !self.routed {
            self.routed = true;
            self.configure_editors();
        }
        self.install(routes, cx);
    }

    pub(crate) fn availability(&self) -> Availability {
        let pending = self.discovering()
            || self
                .servers
                .iter()
                .any(|s| s.status.roster_pending() || !s.available() && s.loading.is_some());
        let error = if self.route_error.is_some()
            || self.initial.is_some()
            || self.servers.iter().any(|s| !s.available())
        {
            self.load_error.as_deref()
        } else {
            None
        };
        if self.connecting.upgrade().is_some() {
            return Availability::Loading;
        }
        if self
            .saved
            .iter()
            .any(|list| list.offers_any() && self.server(&list.server).is_none())
        {
            return Availability::Unselected;
        }
        if self.roster.conversations.is_empty() && !self.rows.is_empty() && !pending {
            return Availability::Offline;
        }
        Availability::resolve(!self.roster.conversations.is_empty(), pending, error)
    }

    pub(crate) fn can_retry(&self) -> bool {
        self.initial.is_some()
            || self.servers.iter().any(|server| {
                server.preview_error
                    || matches!(
                        server.status,
                        Status::Failed(_) | Status::SectionsUnavailable
                    )
            })
    }

    pub(super) fn discover(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.initial.clone() else {
            return;
        };
        if self.discovery.is_some() {
            return;
        }
        self.discovery = Some(run(
            cx,
            async move {
                let machine = client.get::<Machine>("/v1/info").await?;
                Ok((machine, client))
            },
            |sidebar, result, cx| {
                sidebar.discovery = None;
                match result {
                    Ok((machine, client))
                        if sidebar.display.home.is_empty()
                            || sidebar.display.home == machine.id =>
                    {
                        sidebar.install(vec![(machine, client)], cx);
                    }
                    Ok(_) => {
                        sidebar.load_error =
                            Some("The server changed. Reconnect to review it.".into())
                    }
                    Err(error) => sidebar.load_error = Some(error.to_string()),
                }
            },
        ));
        cx.notify();
    }

    fn install(&mut self, routes: Vec<(Machine, Client)>, cx: &mut Context<Self>) {
        self.initial = None;
        self.discovery = None;
        let home = routes
            .first()
            .map(|(machine, _)| machine.id.clone())
            .unwrap_or_default();
        let (routes, error) = self.routes.filter(routes);
        if self.display.home == home && self.route_error == error && self.same_routes(&routes) {
            return;
        }

        self.route_error = error;
        let mut previous = mem::take(&mut self.servers);
        for (machine, client) in routes {
            let server =
                if let Some(index) = previous.iter().position(|s| s.matches(&machine, &client)) {
                    let mut kept = previous.swap_remove(index);
                    kept.machine = machine;
                    kept
                } else {
                    Server::new(machine, client, cx)
                };
            self.servers.push(server);
        }
        Server::update_labels(&mut self.servers);
        if !previous.is_empty()
            && let Some(profile) = &self.profile
        {
            profile.invalidate_menus(cx);
        }
        self.retire(previous);
        self.invalidate_actions();
        self.set_home(&home, cx);
        self.configure_editors();
        for index in 0..self.servers.len() {
            let server = &self.servers[index];
            if matches!(server.status, Status::Pending) && server.loading.is_none() {
                self.load(index, Refresh::Roster, cx);
            }
        }
        self.publish(true, cx);
    }

    fn same_routes(&self, routes: &[(Machine, Client)]) -> bool {
        self.servers.len() == routes.len()
            && self
                .servers
                .iter()
                .zip(routes)
                .all(|(s, (m, c))| s.matches(m, c) && s.machine.name == m.name)
    }

    fn retire(&mut self, previous: Vec<Server>) {
        if previous.is_empty() {
            return;
        }
        let retired = |id: &str| previous.iter().any(|s| s.machine.id == id);
        for server in &previous {
            self.roster.remove(&server.machine.id);
        }
        if self
            .display
            .selected
            .as_deref()
            .is_some_and(|key| retired(split_key(key).0))
        {
            self.display.clear_selection();
        }
    }

    pub(super) fn invalidate_actions(&mut self) {
        self.generation = Rc::default();
        self.search = None;
        self.opening
            .take_if(|operation| !operation.origin.current());
        self.writing
            .take_if(|operation| !operation.origin.current());
    }

    fn set_home(&mut self, home: &str, cx: &mut Context<Self>) {
        if self.display.home != home {
            if self.display.home.is_empty() {
                if let Some(id) = self
                    .display
                    .selected
                    .as_deref()
                    .filter(|id| !id.contains('|'))
                {
                    self.display.selected = Some(qualified(home, id));
                }
                self.display.home = home.to_owned();
            } else {
                self.display.reset_home(home);
            }
            self.profile = None;
            self.restore = Restore::Idle;
        }
        let Some(directory) = &self.directory else {
            return;
        };
        if self.profile.is_some() || self.server(home).is_none() {
            return;
        }
        let profile = Profile::open(directory, home, cx);
        let preferences = profile.read();
        self.profile = Some(profile);
        let task = run(
            cx,
            async move { Ok(preferences.await?) },
            |sidebar, result, cx| {
                sidebar.restore = match result {
                    Ok(prefs) if sidebar.profile.as_ref().is_some_and(Profile::is_current) => {
                        Restore::Waiting(prefs)
                    }
                    _ => Restore::Idle,
                };
                sidebar.finish_loading(false, cx);
            },
        );
        self.restore = Restore::Reading { _task: task };
    }

    pub(super) fn publish(&mut self, reveal: bool, cx: &mut Context<Self>) {
        let mut errors: Vec<_> = self.route_error.iter().cloned().collect();
        for server in &self.servers {
            let message = match &server.status {
                Status::Failed(error) => error.as_str(),
                Status::SectionsUnavailable => "Couldn’t refresh bot sections.",
                _ if server.preview_error => "Couldn’t refresh conversation previews.",
                _ => continue,
            };
            errors.push(format!("{} — {message}", server.label));
        }
        let sections = Document::merge(
            self.servers
                .iter()
                .filter(|s| s.available() || matches!(s.status, Status::Checking))
                .map(|s| &s.sections),
        );
        if let Err(error) = self.roster.update_sections(sections) {
            errors.push(error.to_string());
        }
        self.load_error = (!errors.is_empty()).then(|| errors.join("\n"));
        self.update_search(cx);
        self.finish_loading(reveal, cx);
    }

    fn finish_loading(&mut self, reveal: bool, cx: &mut Context<Self>) {
        let settled = self.servers.iter().all(|s| !s.status.roster_pending());
        let mut restored = None;
        let visible = !self.routed
            || self
                .mount
                .as_ref()
                .is_some_and(|mount| mount.upgrade().is_some());
        if let Some(prefs) = self.restore.take_ready(&self.display, visible, settled)
            && self.profile.as_ref().is_some_and(Profile::is_current)
        {
            if self.pending_open.is_some() {
                self.display.preferences = prefs;
            } else {
                restored = self.display.restore(prefs, &self.roster);
            }
        }
        if visible {
            self.finish_pending_open(cx);
        } else {
            self.pending_open = None;
        }
        self.remember(settled && self.load_error.is_none());
        self.rebuild(reveal || restored.is_some(), cx);
        if let Some(session) = restored {
            self.open(Some(session), cx);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Availability, Display, Preferences, Restore};

    #[test]
    fn hidden_desks_wait_for_bots_mode_and_the_complete_roster_before_restoring_once() {
        let mut restore = Restore::Waiting(Preferences {
            last_bot_id: Some("peer|bot".into()),
            ..Preferences::default()
        });
        let display = Display::default();
        assert!(restore.take_ready(&display, false, true).is_none());
        assert!(restore.take_ready(&display, true, false).is_none());
        let prefs = restore.take_ready(&display, true, true).unwrap();
        assert_eq!(prefs.last_bot_id.as_deref(), Some("peer|bot"));
        assert!(restore.take_ready(&display, true, true).is_none());
    }

    #[test]
    fn window_preferences_are_available_before_mount_or_rosters_finish() {
        let mut display = Display::new("home");
        display.window_selection = true;
        let mut restore = Restore::Waiting(Preferences {
            archived_expanded: true,
            ..Preferences::default()
        });
        let prefs = restore.take_ready(&display, false, false).unwrap();
        assert!(prefs.archived_expanded);
        assert!(!restore.pending());
        assert!(restore.take_ready(&display, true, true).is_none());
    }

    #[test]
    fn a_partial_or_failed_roster_never_prompts_for_a_first_bot() {
        for pending in [true, false] {
            assert_eq!(
                Availability::resolve(true, pending, Some("offline")),
                Availability::Unselected
            );
        }
        assert_eq!(
            Availability::resolve(false, true, None),
            Availability::Loading
        );
        assert_eq!(
            Availability::resolve(false, false, Some("offline")),
            Availability::Failed("offline".into())
        );
        assert_eq!(
            Availability::resolve(false, false, None),
            Availability::Empty
        );
    }
}
