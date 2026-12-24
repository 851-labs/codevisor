use super::{
    ConnectionId, Session, Target, Workspace,
    sources::{Source, Sources},
};
use desktop_core::navigation::Project;
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct Bots(HashMap<ConnectionId, Vec<String>>);

impl Bots {
    pub(super) fn set(&mut self, sessions: &[(ConnectionId, &str)]) {
        self.0.clear();
        for &(connection, id) in sessions {
            self.0
                .entry(connection)
                .or_default()
                .push(id.to_ascii_lowercase());
        }
    }

    fn on(&self, connection: ConnectionId) -> &[String] {
        self.0.get(&connection).map_or(&[], Vec::as_slice)
    }
}

#[derive(Clone, Copy)]
pub(super) struct Chat<'a> {
    pub(super) source: Source<'a>,
    pub(super) session: &'a Session,
    pub(super) workspace: Option<&'a Workspace>,
    pub(super) project: Option<&'a Project>,
}

impl<'a> Chat<'a> {
    pub(super) fn new(source: Source<'a>, session: &'a Session) -> Option<Self> {
        let (server, _, nav) = source;
        if session.is_archived
            || session.id.trim().is_empty()
            || session.server_id.as_deref().is_some_and(|id| id != server)
        {
            return None;
        }
        let mut projects = nav
            .projects
            .iter()
            .filter(|p| p.id.eq_ignore_ascii_case(&session.project_id));
        let project = projects.next();
        if projects.next().is_some() {
            return None;
        }
        let workspace = assignment(source, session)?;
        Some(Self {
            source,
            session,
            workspace,
            project,
        })
    }

    pub(super) fn target(&self, sources: &Sources<'_, '_>) -> (Target, Option<String>) {
        let (server, client, nav) = self.source;
        let bots = sources.bots.on(client.connection_id());
        let confirmed = |id: &str| bots.iter().any(|bot| bot.eq_ignore_ascii_case(id));
        if confirmed(&self.session.id) {
            return (Target::Unmanaged, None);
        }
        let main = self.workspace.and_then(|ws| ws.main_session_id.as_deref());
        let mut candidates = bots
            .iter()
            .filter_map(|id| sources.record(server, id))
            .filter(|(_, bot)| {
                bot.project_id
                    .eq_ignore_ascii_case(&self.session.project_id)
            });
        if let Some((source, bot)) = candidates.next() {
            let Some(owner) = Chat::new(source, bot) else {
                return (Target::Unmanaged, None);
            };
            if candidates.next().is_some() {
                return (Target::Unmanaged, None);
            }
            return (self.helper_target(owner), Some(bot.id.clone()));
        }
        if self.project.is_some_and(|p| p.is_bot) {
            return (Target::Unmanaged, None);
        }
        if let Some(ws) = self.workspace {
            if !ws.project_id.eq_ignore_ascii_case(&self.session.project_id) {
                return (self.chat_target(), None);
            }
            if main.is_some_and(confirmed) {
                return (Target::Unmanaged, None);
            }
            let first = main.or_else(|| nav.panes_for(&ws.id).find_map(|p| p.session_id()));
            if first.is_some_and(|id| id.eq_ignore_ascii_case(&self.session.id)) {
                return (Target::Workspace(ws.id.clone()), None);
            }
        }
        (self.chat_target(), None)
    }

    fn helper_target(&self, bot: Chat<'_>) -> Target {
        let Some(ws) = self.workspace.filter(|ws| is_main(ws, self.session)) else {
            return self.chat_target();
        };
        let (server, _, nav) = self.source;
        if nav
            .bot_helper_home(server, ws, [bot.session.id.as_str()])
            .is_none()
        {
            return Target::Unmanaged;
        }
        Target::Workspace(ws.id.clone())
    }

    fn chat_target(&self) -> Target {
        let can_archive = self.session.workspace_id.is_none()
            || self.workspace.is_some_and(|ws| {
                ws.main_session_id.as_deref().is_some_and(|id| {
                    !id.trim().is_empty() && !id.eq_ignore_ascii_case(&self.session.id)
                })
            });
        Target::Chat { can_archive }
    }
}

fn is_main(workspace: &Workspace, session: &Session) -> bool {
    workspace
        .main_session_id
        .as_deref()
        .is_some_and(|id| id.eq_ignore_ascii_case(&session.id))
}

fn assignment<'a>(source: Source<'a>, session: &Session) -> Option<Option<&'a Workspace>> {
    let (server, _, nav) = source;
    let mut panes = nav.panes.iter().filter(|p| {
        p.session_id()
            .is_some_and(|id| id.eq_ignore_ascii_case(&session.id))
    });
    let pane = panes.next();
    if panes.next().is_some()
        || pane
            .and_then(|p| p.resource_server_id.as_deref())
            .is_some_and(|id| id != server)
    {
        return None;
    }
    let mut homes = nav.workspaces.iter().filter(|ws| is_main(ws, session));
    let main = homes.next();
    if homes.next().is_some() {
        return None;
    }
    let assignments = [
        session.workspace_id.as_deref(),
        pane.map(|p| p.workspace_id.as_str()),
        main.map(|ws| ws.id.as_str()),
    ];
    let mut ids = assignments.into_iter().flatten();
    let Some(id) = ids.next() else {
        return Some(None);
    };
    if id.trim().is_empty() || ids.any(|other| !other.eq_ignore_ascii_case(id)) {
        return None;
    }
    let mut workspaces = nav
        .workspaces
        .iter()
        .filter(|ws| ws.id.eq_ignore_ascii_case(id));
    let ws = workspaces.next()?;
    if workspaces.next().is_some() || ws.server_id != server || ws.is_archived {
        return None;
    }
    let assigned = session.workspace_id.is_some() || main.is_some();
    if assigned && !ws.project_id.eq_ignore_ascii_case(&session.project_id) {
        return None;
    }
    Some(Some(ws))
}
