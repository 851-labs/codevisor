mod actions;
mod activation;
mod controls;
mod destinations;
mod dialogs;
mod documents;
mod drag;
#[cfg(any(feature = "ui-frames", test))]
mod frame;
mod loading;
mod menu;
mod navigation;
mod profile;
mod refresh;
mod requests;
mod roster;
mod routes;
mod saved;
pub use saved::{BotListUpdate, BotMachine, ConnectBot, SandboxLink, SavedBots};
mod view;

use crate::{
    BotEditorOptions, BotEvent,
    conversation::{Bot, qualified, valid_id},
    editor::{Editor, EditorHost, Target},
    search::SearchMenu,
};
pub use actions::BotAttentionChange;
use desktop_core::Client;
use desktop_ui::run_in;
pub use destinations::{BotDestination, BotIdentity};
use gpui::{
    App, Context, EventEmitter, FocusHandle, ListAlignment, ListOffset, ListState, Task, Window, px,
};
pub(crate) use loading::Availability;
pub use navigation::BotNavigation;
pub use profile::MachineFavorites;
use profile::Profile;
use roster::{Display, Roster, Row};
use routes::{Origin, Server, Status};
use std::{
    io,
    path::{Path, PathBuf},
    rc::Rc,
};
use uuid::Uuid;

pub struct BotSidebar {
    activation: Option<activation::Guard>,
    initial: Option<Client>,
    discovery: Option<Task<()>>,
    routed: bool,
    uses_navigation_feed: bool,
    routes: routes::Routes,
    servers: Vec<Server>,
    route_error: Option<String>,
    generation: Rc<()>,
    editor_options: BotEditorOptions,
    editors: EditorHost,
    opening: Option<actions::Operation>,
    pending_open: Option<destinations::PendingOpen>,
    directory: Option<PathBuf>,
    profile: Option<Profile>,
    mount: Option<gpui::WeakEntity<crate::BotsHome>>,
    restore: loading::Restore,
    roster: Roster,
    saved: Vec<SavedBots>,
    connecting: std::rc::Weak<ConnectBot>,
    display: Display,
    rows: Vec<Row>,
    list: ListState,
    reorder: drag::Reorder,
    focus: FocusHandle,
    search: Option<gpui::Entity<SearchMenu>>,
    device: Uuid,
    writing: Option<actions::Operation>,
    load_error: Option<String>,
    write_error: Option<String>,
}

impl EventEmitter<BotEvent> for BotSidebar {}

impl gpui::Focusable for BotSidebar {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl BotSidebar {
    pub fn new(client: Client, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self::start(client, None, "", cx)
    }

    pub fn new_with_profile(
        client: Client,
        profile_dir: &Path,
        machine_id: &str,
        _window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::start(client, Some(profile_dir.to_owned()), machine_id, cx)
    }

    pub fn new_in_desk(
        client: Client,
        profile_dir: &Path,
        machine_id: &str,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut sidebar = Self::start(client, Some(profile_dir.to_owned()), machine_id, cx);
        sidebar.uses_navigation_feed = true;
        sidebar.display.window_selection = true;
        sidebar
    }

    pub fn reset_local(profile_dir: &Path, cx: &mut App) -> Task<io::Result<()>> {
        Profile::reset(profile_dir, None, cx)
    }

    pub fn reset_machine(
        profile_dir: &Path,
        machine_id: &str,
        cx: &mut App,
    ) -> Task<io::Result<()>> {
        Profile::reset(profile_dir, Some(machine_id), cx)
    }

    fn start(
        client: Client,
        directory: Option<PathBuf>,
        machine: &str,
        cx: &mut Context<Self>,
    ) -> Self {
        let weak = cx.weak_entity();
        cx.defer(move |cx| {
            let _ = weak.update(cx, |sidebar, cx| sidebar.discover(cx));
        });
        Self {
            initial: Some(client),
            activation: None,
            discovery: None,
            routed: false,
            uses_navigation_feed: false,
            routes: routes::Routes::default(),
            servers: Vec::new(),
            generation: Rc::default(),
            route_error: None,
            editors: EditorHost::default(),
            editor_options: BotEditorOptions::default(),
            opening: None,
            pending_open: None,
            directory,
            profile: None,
            mount: None,
            restore: loading::Restore::Idle,
            roster: Roster::default(),
            saved: Vec::new(),
            connecting: Default::default(),
            display: Display::new(machine),
            rows: vec![],
            list: ListState::new(0, ListAlignment::Top, px(48.)),
            reorder: drag::Reorder::default(),
            focus: cx.focus_handle(),
            search: None,
            device: Uuid::new_v4(),
            writing: None,
            load_error: None,
            write_error: None,
        }
    }

    pub fn set_selected_session(&mut self, session_id: Option<String>, cx: &mut Context<Self>) {
        self.set_selected_on(&self.display.home.clone(), session_id, cx);
    }

    pub fn set_selected_on(
        &mut self,
        machine_id: &str,
        session_id: Option<String>,
        cx: &mut Context<Self>,
    ) {
        if !machine_id.is_empty() && !valid_id(machine_id) {
            return;
        }
        if session_id.as_deref().is_some_and(|id| !valid_id(id)) {
            return;
        }
        let active = if self.initial.is_some() {
            machine_id == self.display.home
        } else {
            self.server(machine_id)
                .is_some_and(|s| s.status.registered())
        };
        if !active {
            return;
        }
        let session = session_id.map(|id| qualified(machine_id, &id));
        if self.display.select(session) {
            self.pending_open = None;
            self.remember(false);
            self.rebuild(true, cx);
        }
    }

    pub fn set_editor_options(&mut self, options: BotEditorOptions) {
        self.editor_options = options;
        self.configure_editors();
    }

    fn configure_editors(&mut self) {
        let mut options = self.editor_options.for_editor(self.routed);
        for server in &self.servers {
            if server.status.registered() {
                options = options.with_machine(&server.machine.id, server.client.clone());
            }
        }
        self.editors.set(options);
    }

    pub fn can_create_bot(&self) -> bool {
        self.server(&self.display.home)
            .is_some_and(|server| server.status.registered())
    }

    pub fn new_bot(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.edit(Target::Create, window, cx);
    }

    pub fn edit_selected(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(bot) = self.selected().filter(|bot| !bot.is_archived) {
            self.edit(Target::Edit(bot.clone()), window, cx);
        }
    }

    pub fn archive_selected(&mut self, cx: &mut Context<Self>) {
        if let Some(bot) = self.selected().filter(|bot| !bot.is_archived) {
            self.archive(bot.clone(), true, cx);
        }
    }

    pub fn fork_selected(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(bot) = self.selected().filter(|bot| !bot.is_archived) {
            self.edit(Target::Fork(bot.clone()), window, cx);
        }
    }

    pub fn step(&mut self, offset: isize, cx: &mut Context<Self>) {
        if let Some(session) = self.roster.step(&self.rows, &self.display, offset) {
            self.open(Some(session), cx);
        }
    }

    fn selected(&self) -> Option<&Bot> {
        self.roster.by_session(self.display.selected.as_deref()?)
    }

    fn server(&self, machine: &str) -> Option<&Server> {
        self.servers
            .iter()
            .find(|server| server.machine.id == machine)
    }

    fn can_edit_sections(&self) -> bool {
        !self.servers.is_empty()
            && self.route_error.is_none()
            && self.writing.is_none()
            && !self.restore.pending()
            && self
                .servers
                .iter()
                .all(|s| matches!(s.status, Status::Ready))
    }

    fn remember(&mut self, sections_changed: bool) {
        if self.restore.pending() {
            return;
        }
        let pruned = sections_changed && self.display.prune(&self.roster.sections);
        if let Some(profile) = &self.profile
            && (self.display.remember(&self.roster) || pruned)
        {
            profile.save(&self.display.preferences);
        }
    }

    fn toggle(&mut self, row: Row, cx: &mut Context<Self>) {
        if self.restore.pending() {
            return;
        }
        self.display.toggle(row);
        if let Some(profile) = &self.profile {
            profile.save(&self.display.preferences);
        }
        self.rebuild(false, cx);
    }

    fn edit(&mut self, target: Target, window: &mut Window, cx: &mut Context<Self>) {
        let machine = match &target {
            Target::Create => &self.display.home,
            Target::Edit(bot) | Target::Fork(bot) => &bot.server_id,
        };
        let Some(server) = self.server(machine).filter(|s| s.status.registered()) else {
            self.write_error = Some("Connect to the bot’s machine and try again.".into());
            cx.notify();
            return;
        };
        if self.opening.is_some() || self.writing.is_some() {
            return;
        }
        let origin = server.origin();
        let route = origin.clone();
        let connection = origin.connection();
        self.write_error = None;
        let task = run_in(
            window,
            cx,
            async move {
                match &target {
                    Target::Create => origin.verify().await?,
                    Target::Edit(bot) | Target::Fork(bot) => origin.verify_bot(bot).await?,
                }
                Ok((origin, target))
            },
            move |sidebar, result, window, cx| {
                sidebar.opening = None;
                match result {
                    Ok((origin, target)) if origin.current() => {
                        sidebar.show_editor(origin, target, window, cx)
                    }
                    Ok(_) => {}
                    Err(error) => {
                        sidebar.write_error = Some(error.to_string());
                        sidebar.refresh_machine(connection, cx);
                    }
                }
            },
        );
        self.opening = Some(actions::Operation {
            origin: route,
            _task: task,
        });
        cx.notify();
    }

    fn show_editor(
        &mut self,
        origin: Origin,
        target: Target,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let editor = Editor::open(origin.client.clone(), &self.editors, target, window, cx);
        cx.subscribe(&editor, move |sidebar, _, event: &BotEvent, cx| {
            if !origin.current() {
                return;
            }
            match event {
                BotEvent::Changed(connection) => {
                    if sidebar
                        .servers
                        .iter()
                        .any(|s| s.client.connection_id() == *connection)
                    {
                        sidebar.reload_machine_after_write(*connection, cx);
                        cx.emit(event.clone());
                    }
                }
                BotEvent::OpenSession(id) => sidebar.emit_session(&origin, id.clone(), cx),
                BotEvent::Home => sidebar.open(None, cx),
                BotEvent::SwitchServer => (),
                BotEvent::OpenMachineSession {
                    machine_id,
                    session_id,
                    ..
                } => {
                    if sidebar.server(machine_id).is_some_and(|server| {
                        server
                            .origin()
                            .accepts_editor_session(&server.status, event)
                    }) {
                        sidebar.pending_open = None;
                        sidebar.set_selected_on(machine_id, Some(session_id.clone()), cx);
                        cx.emit(event.clone());
                    } else {
                        sidebar.write_error = Some(
                            "Bot saved. Reconnect to its machine to open the conversation.".into(),
                        );
                        cx.notify();
                    }
                }
            }
        })
        .detach();
    }

    fn open(&mut self, session: Option<String>, cx: &mut Context<Self>) {
        self.pending_open = None;
        let Some(session) = session else {
            self.set_selected_session(None, cx);
            cx.emit(BotEvent::Home);
            return;
        };
        let Some(bot) = self.roster.by_session(&session) else {
            return;
        };
        let Some(server) = self.server(&bot.server_id) else {
            return;
        };
        if matches!(server.status, Status::Checking) {
            self.pending_open = Some(destinations::PendingOpen::new(server.origin(), bot));
        } else if server.available() {
            self.emit_session(&server.origin(), bot.session_id.clone(), cx);
        }
    }

    fn emit_session(&mut self, origin: &Origin, session_id: String, cx: &mut Context<Self>) {
        if !origin.current() || !valid_id(&session_id) {
            return;
        }
        self.pending_open = None;
        let machine_id = origin.machine.id.clone();
        self.set_selected_on(&machine_id, Some(session_id.clone()), cx);
        if self.routed {
            cx.emit(BotEvent::OpenMachineSession {
                machine_id,
                session_id,
                connection: origin.connection(),
            });
        } else {
            cx.emit(BotEvent::OpenSession(session_id));
        }
    }

    fn rebuild(&mut self, reveal: bool, cx: &mut Context<Self>) {
        let mut rows = self.roster.rows(&self.display);
        self.include_saved(&mut rows);
        self.reorder.rebuild(&self.roster, &rows);
        if rows != self.rows {
            let prefix = self
                .rows
                .iter()
                .zip(&rows)
                .take_while(|(a, b)| a == b)
                .count();
            let suffix = self.rows[prefix..]
                .iter()
                .rev()
                .zip(rows[prefix..].iter().rev())
                .take_while(|(a, b)| a == b)
                .count();
            self.list.splice(
                prefix..self.rows.len() - suffix,
                rows.len() - prefix - suffix,
            );
            self.rows = rows;
        }
        if reveal
            && let Some(index) = self.rows.iter().position(|&row| {
                self.roster
                    .bot(row)
                    .is_some_and(|bot| self.display.selected(bot))
            })
        {
            if self.list.bounds_for_item(index).is_none() {
                self.list.scroll_to(ListOffset {
                    item_ix: index,
                    offset_in_item: px(0.),
                });
            } else {
                self.list.scroll_to_reveal_item(index);
            }
        }
        cx.notify();
    }
}
