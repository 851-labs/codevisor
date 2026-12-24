use super::{
    ConnectionId, Session, Target, Workspace,
    index::folded,
    sources::{Source, Sources},
};
use desktop_core::navigation::Project;
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct Bots(HashMap<ConnectionId, HashMap<String, bool>>);

impl Bots {
    pub(super) fn set(&mut self, sessions: &[(ConnectionId, &str)]) {
        self.0.clear();
        for &(connection, id) in sessions {
            self.0
                .entry(connection)
                .or_default()
                .entry(id.to_ascii_lowercase())
                .and_modify(|unique| *unique = false)
                .or_insert(true);
        }
    }

    pub(super) fn unique(&self, connection: ConnectionId, id: &str) -> Option<bool> {
        self.0.get(&connection)?.get(folded(id).as_ref()).copied()
    }
}

#[derive(Clone, Copy)]
pub(super) struct Chat<'a> {
    pub(super) source: Source<'a>,
    pub(super) session: &'a Session,
    pub(super) workspace: Option<&'a Workspace>,
    pub(super) first_pane: Option<&'a str>,
    pub(super) project: Option<&'a Project>,
}

impl Chat<'_> {
    pub(super) fn target(&self, sources: &Sources<'_, '_>) -> (Target, Option<String>) {
        let (_, client, _) = self.source;
        let confirmed = |id: &str| sources.bots.unique(client.connection_id(), id).is_some();
        if confirmed(&self.session.id) {
            return (Target::Unmanaged, None);
        }
        let main = self.workspace.and_then(|ws| ws.main_session_id.as_deref());
        if let Some(candidate) = sources.bot(*self) {
            let Some(owner) = candidate else {
                return (Target::Unmanaged, None);
            };
            return (self.helper_target(owner), Some(owner.session.id.clone()));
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
            let first = main.or(self.first_pane);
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
        let distinct_home = bot.workspace.is_some_and(|home| {
            bot.session.workspace_id.is_some()
                && is_main(home, bot.session)
                && !home.id.eq_ignore_ascii_case(&ws.id)
        });
        if !self.project.is_some_and(|project| project.is_bot)
            || self.session.workspace_id.is_none()
            || self.session.is_detached
            || !self.attached()
            || !distinct_home
        {
            return Target::Unmanaged;
        }
        Target::Workspace(ws.id.clone())
    }

    fn attached(&self) -> bool {
        let chat = self.session;
        chat.created_by_agent_machine_id
            .as_deref()
            .zip(chat.created_by_agent_id.as_deref())
            .or_else(|| {
                chat.forked_from_agent_machine_id
                    .as_deref()
                    .zip(chat.forked_from_agent_id.as_deref())
            })
            .is_some_and(|(machine, id)| {
                !machine.trim().is_empty()
                    && !id.trim().is_empty()
                    && (machine != self.source.0 || !id.eq_ignore_ascii_case(&chat.id))
            })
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
