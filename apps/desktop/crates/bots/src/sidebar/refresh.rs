use super::{
    BotSidebar, Origin, Status,
    requests::{Load, Refresh},
    routes::Loaded,
};
use crate::conversation::Navigation;
use anyhow::Result;
use desktop_core::ConnectionId;
use gpui::Context;

impl BotSidebar {
    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        if self.initial.is_some() {
            self.discover(cx);
            return;
        }
        for index in 0..self.servers.len() {
            self.load(index, Refresh::Roster, cx);
        }
    }

    pub fn refresh_machine(&mut self, connection: ConnectionId, cx: &mut Context<Self>) {
        let Some(index) = self.index(connection) else {
            return;
        };
        self.servers[index].status.recheck();
        Load::invalidate(connection, cx);
        self.load(index, Refresh::Roster, cx);
        cx.notify();
    }

    pub fn refresh_navigation(&mut self, connection: ConnectionId, cx: &mut Context<Self>) {
        let Some(index) = self.index(connection) else {
            return;
        };
        let server = &self.servers[index];
        if !server.status.registered() && server.loading.is_none() {
            self.load(index, Refresh::Roster, cx);
            return;
        }
        if server.available() && self.roster.conversations.is_empty() {
            return;
        }
        self.load(index, Refresh::Navigation, cx);
    }

    fn index(&self, connection: ConnectionId) -> Option<usize> {
        self.servers
            .iter()
            .position(|s| s.client.connection_id() == connection)
    }

    pub(super) fn reload_machine_after_write(
        &mut self,
        connection: ConnectionId,
        cx: &mut Context<Self>,
    ) {
        if let Some(index) = self.index(connection) {
            Load::invalidate(connection, cx);
            self.load(index, Refresh::Roster, cx);
        }
    }

    pub(super) fn reload_after_write(&mut self, cx: &mut Context<Self>) {
        for server in &mut self.servers {
            server.loading = None;
            Load::invalidate(server.client.connection_id(), cx);
        }
        self.refresh(cx);
    }

    pub(super) fn load(&mut self, index: usize, refresh: Refresh, cx: &mut Context<Self>) {
        let server = &mut self.servers[index];
        if let Some(active) = &server.loading {
            if refresh == Refresh::Roster && active.refresh == Refresh::Navigation {
                server.loading = None;
            } else {
                if active.started() {
                    refresh.enqueue(&mut server.queued);
                }
                return;
            }
        }
        if self
            .writing
            .as_ref()
            .is_some_and(|write| write.origin.connection() == server.client.connection_id())
        {
            refresh.enqueue(&mut server.queued);
            return;
        }
        server.queued = None;
        server.loading = Some(Load::start(
            server.origin(),
            self.directory.as_deref(),
            refresh,
            cx,
        ));
        if refresh == Refresh::Roster {
            cx.notify();
        }
    }

    pub(super) fn receive(
        &mut self,
        origin: Origin,
        result: Result<Loaded>,
        cx: &mut Context<Self>,
    ) {
        let Some(index) = self.index(origin.connection()) else {
            return;
        };
        let server = &mut self.servers[index];
        server.loading = None;
        let queued = server.queued.take();
        if queued == Some(Refresh::Roster) {
            self.load(index, Refresh::Roster, cx);
            return;
        }
        let registered = server.status.registered();
        let preview = matches!(&result, Ok(Loaded::Navigation(_)));
        let preview_error = server.preview_error;
        let reveal = self.selected().is_none();
        if let Err(error) = result.and_then(|loaded| self.accept(index, loaded)) {
            self.roster.remove(&origin.machine.id);
            if let Some(profile) = &self.profile {
                profile.invalidate_menus(cx);
            }
            self.servers[index].failed(error);
            self.invalidate_actions();
        }
        if registered != self.servers[index].status.registered() {
            self.configure_editors();
        }
        if queued == Some(Refresh::Navigation) && self.servers[index].available() {
            self.refresh_navigation(origin.connection(), cx);
        }
        if !preview {
            self.load_missing_activity(cx);
        }
        let server = &self.servers[index];
        if preview && server.available() && preview_error == server.preview_error {
            self.update_search(cx);
            self.rebuild(false, cx);
        } else {
            self.publish(reveal, cx);
        }
    }

    fn load_missing_activity(&mut self, cx: &mut Context<Self>) {
        for index in 0..self.servers.len() {
            let server = &self.servers[index];
            if server.available()
                && server.loading.is_none()
                && !server.preview_error
                && self.roster.needs_activity(&server.machine.id)
            {
                self.load(index, Refresh::Navigation, cx);
            }
        }
    }

    fn accept(&mut self, index: usize, loaded: Loaded) -> Result<()> {
        let server = &mut self.servers[index];
        let machine = &server.machine.id;
        match loaded {
            Loaded::Roster { snapshot, sections } => {
                self.roster.replace(machine, snapshot);
                server.preview_error = false;
                server.status = match sections {
                    Some(document) => {
                        server.sections = document;
                        Status::Ready
                    }
                    None => Status::SectionsUnavailable,
                };
            }
            Loaded::Navigation(navigation) => {
                server.preview_error = navigation.is_none();
                if let Some(nav) = navigation
                    && server.available()
                {
                    self.update_previews(index, nav)?;
                }
            }
        }
        Ok(())
    }

    fn update_previews(&mut self, index: usize, nav: Navigation) -> Result<()> {
        let machine = &self.servers[index].machine.id;
        let bots = self
            .roster
            .conversations
            .iter()
            .filter(|c| &c.bot.server_id == machine)
            .map(|c| c.bot.clone())
            .collect::<Vec<_>>();
        nav.verify(machine, &bots)?;
        self.roster.replace(machine, nav.snapshot(machine, bots));
        Ok(())
    }
}
