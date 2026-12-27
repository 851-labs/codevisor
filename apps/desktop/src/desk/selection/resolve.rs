use super::{Code, Desk, Destination, Memory, Mode, Owner, Restore, Target, Workspace};
use desktop_bots::BotDestination;
use desktop_core::navigation::Navigation;
use gpui::App;
use uuid::Uuid;

#[cfg(test)]
mod tests;

#[derive(PartialEq, Eq, Debug)]
enum Candidate<T> {
    Ready(T),
    Pending,
    Gone,
}

impl<T> Candidate<T> {
    fn map<U>(self, f: impl FnOnce(T) -> U) -> Candidate<U> {
        match self {
            Self::Ready(value) => Candidate::Ready(f(value)),
            Self::Pending => Candidate::Pending,
            Self::Gone => Candidate::Gone,
        }
    }

    fn next(self, fallback: impl FnOnce() -> Self) -> Self {
        match self {
            Self::Gone => fallback(),
            other => other,
        }
    }
}

impl Desk {
    pub(crate) fn selection_plan(
        &self,
        connecting: impl Fn(&str) -> bool,
        cx: &App,
    ) -> Option<Restore> {
        let mode = self.selection.pending?;
        if !self.visible
            || self.loading
            || self.offline.is_some()
            || self.modal_open()
            || self.pending_destination.is_some()
        {
            return None;
        }
        let saved = self.selection_memory(cx)?;
        let owner = match mode {
            Mode::Code => saved.code.as_ref().map(|s| &s.owner),
            Mode::Bots => saved.chat.as_ref().map(|s| &s.owner),
        };
        let primary = match owner.map(|owner| self.candidate(owner, &connecting, cx)) {
            Some(Candidate::Pending) => Candidate::Pending,
            Some(Candidate::Ready(desk)) => match mode {
                Mode::Code => desk.code_candidate(saved, connecting, cx),
                Mode::Bots => self.bot_candidate(desk, saved, cx),
            },
            _ => Candidate::Gone,
        };
        let resolved = primary.next(|| {
            if mode == Mode::Bots {
                self.first_bot(cx)
            } else {
                Candidate::Gone
            }
        });
        match resolved {
            Candidate::Pending => None,
            Candidate::Ready(restore) => Some(restore),
            Candidate::Gone => Some(Restore {
                connection: self.client.connection_id(),
                mode,
                target: Target::Destination(None),
                fallback: saved.code.is_some(),
                missing_bot: false,
            }),
        }
    }

    fn candidate<'a>(
        &'a self,
        owner: &Owner,
        connecting: impl Fn(&str) -> bool,
        cx: &'a App,
    ) -> Candidate<&'a Self> {
        if owner.server == self.machine.id {
            return self.match_owner(owner);
        }
        if self.direct_scope().is_some() {
            return Candidate::Gone;
        }
        let Some(client) = self.routes.lookup(&owner.server) else {
            return if owner.device().is_some_and(connecting) {
                Candidate::Pending
            } else {
                Candidate::Gone
            };
        };
        let Some(other) = self.peer(client.connection_id()) else {
            return Candidate::Gone;
        };
        let desk = other.read(cx);
        if desk.client.connection_id() != client.connection_id() || desk.direct_scope().is_some() {
            return Candidate::Gone;
        }
        desk.match_owner(owner)
    }

    fn match_owner(&self, owner: &Owner) -> Candidate<&Self> {
        if *owner != self.owner
            || (self.client.is_relayed() && !self.routes.approved(self.machine_id(), &self.client))
            || self.offline.is_some()
        {
            Candidate::Gone
        } else if self.loading {
            Candidate::Pending
        } else {
            Candidate::Ready(self)
        }
    }

    fn code_candidate(
        &self,
        saved: &Memory,
        connecting: impl Fn(&str) -> bool,
        cx: &App,
    ) -> Candidate<Restore> {
        let Some(code) = &saved.code else {
            return Candidate::Gone;
        };
        code_target(
            code,
            |id| self.has_launch(id),
            |ws| self.workspace_candidate(ws, connecting, cx),
        )
        .map(|target| Restore {
            connection: self.client.connection_id(),
            mode: Mode::Code,
            target,
            fallback: false,
            missing_bot: false,
        })
    }

    fn workspace_candidate(
        &self,
        ws: &Workspace,
        connecting: impl Fn(&str) -> bool,
        cx: &App,
    ) -> Candidate<Destination> {
        let resource = match ws
            .chat
            .as_ref()
            .map(|chat| self.candidate(&chat.owner, connecting, cx))
        {
            Some(Candidate::Ready(desk)) => Some(&desk.owner),
            Some(Candidate::Pending) => return Candidate::Pending,
            _ => None,
        };
        let focus = self
            .state
            .layouts
            .get(&ws.id)
            .map(|layout| layout.focus.as_str());
        match workspace(&self.nav, &self.machine.id, ws, resource, focus) {
            Some(destination) => Candidate::Ready(destination),
            None => Candidate::Gone,
        }
    }

    fn bot_candidate(&self, owner: &Self, saved: &Memory, cx: &App) -> Candidate<Restore> {
        let sidebar = self.bot_sidebar.read(cx);
        let Some(bot) = &saved.chat else {
            return Candidate::Gone;
        };
        let server = &owner.machine.id;
        if let Some(bot) = sidebar.bot_destination(server, &bot.id) {
            return self.bot_target(bot, cx);
        }
        if sidebar.roster_pending(server) {
            Candidate::Pending
        } else {
            Candidate::Gone
        }
    }

    fn first_bot(&self, cx: &App) -> Candidate<Restore> {
        let sidebar = self.bot_sidebar.read(cx);
        for bot in sidebar.destinations() {
            let candidate = self.bot_target(bot, cx);
            if !matches!(candidate, Candidate::Gone) {
                return candidate;
            }
        }
        if sidebar.roster_pending(self.machine_id())
            || self
                .peers
                .iter()
                .any(|p| sidebar.roster_pending(&p.machine.id))
        {
            Candidate::Pending
        } else {
            Candidate::Gone
        }
    }

    fn bot_target(&self, bot: BotDestination<'_>, cx: &App) -> Candidate<Restore> {
        if bot.is_archived
            || !self
                .session_client(Some(bot.machine_id))
                .is_some_and(|client| client.connection_id() == bot.connection)
        {
            return Candidate::Gone;
        }
        let owner = if bot.connection == self.client.connection_id() {
            self
        } else {
            let Some(peer) = self.peer(bot.connection) else {
                return Candidate::Gone;
            };
            let desk = peer.read(cx);
            if self.direct_scope().is_some()
                || desk.direct_scope().is_some()
                || !desk.routes.approved(desk.machine_id(), &desk.client)
            {
                return Candidate::Gone;
            }
            desk
        };
        if owner.machine_id() != bot.machine_id
            || owner.client.connection_id() != bot.connection
            || owner.offline.is_some()
        {
            return Candidate::Gone;
        }
        if owner.loading {
            return Candidate::Pending;
        }
        let destination = bot_workspace(&owner.nav, bot.machine_id, bot.session_id);
        Candidate::Ready(Restore {
            connection: bot.connection,
            mode: Mode::Bots,
            missing_bot: destination.is_none(),
            target: Target::Destination(destination),
            fallback: false,
        })
    }
}

fn code_target(
    code: &Code,
    has_launch: impl FnOnce(Uuid) -> bool,
    resolve_workspace: impl FnOnce(&Workspace) -> Candidate<Destination>,
) -> Candidate<Target> {
    match (&code.workspace, code.launch) {
        (None, Some(id)) if has_launch(id) => Candidate::Ready(Target::Launch(id)),
        (_, Some(_)) => Candidate::Gone,
        (Some(ws), None) => resolve_workspace(ws).map(|dest| Target::Destination(Some(dest))),
        (None, None) => Candidate::Ready(Target::Destination(None)),
    }
}

pub(super) fn workspace(
    nav: &Navigation,
    server: &str,
    saved: &Workspace,
    resource: Option<&Owner>,
    focus: Option<&str>,
) -> Option<Destination> {
    let ws = nav.workspace(&saved.id)?;
    if ws.server_id != server
        || ws.is_archived != saved.archived
        || ws.project_id != saved.project
        || crate::desk::bots::in_bot_sidebar(ws, nav.project(&ws.project_id)?)
    {
        return None;
    }
    let pane = saved
        .chat
        .as_ref()
        .filter(|chat| Some(&chat.owner) == resource)
        .and_then(|chat| {
            nav.panes_for(&ws.id).find(|p| {
                p.session_id() == Some(&chat.session)
                    && p.resource_server_id.as_deref().unwrap_or(server) == chat.owner.server
            })
        });
    let focus_is_guest = nav.panes_for(&ws.id).any(|p| {
        Some(p.id.as_str()) == focus
            && p.resource_server_id
                .as_deref()
                .is_some_and(|id| id != server)
    });
    let pane = match pane {
        Some(pane) => pane.id.clone(),
        None if !ws.is_archived
            && saved.chat.is_some()
            && nav.panes_for(&ws.id).all(|p| {
                crate::layout::LocalTab::is_blank(p) || !crate::desk::reconcile::supported(p)
            }) =>
        {
            String::new()
        }
        None if saved.chat.is_some() || focus_is_guest => nav
            .panes_for(&ws.id)
            .find(|p| crate::desk::workspace::is_primary(ws, p))?
            .id
            .clone(),
        None => String::new(),
    };
    Some(Destination {
        workspace: ws.id.clone(),
        pane,
    })
}

pub(in crate::desk) fn bot_workspace(
    nav: &Navigation,
    server: &str,
    session: &str,
) -> Option<Destination> {
    let mut matches = nav.workspaces.iter().filter(|ws| {
        ws.server_id == server
            && !ws.is_archived
            && ws.main_session_id.as_deref() == Some(session)
            && nav.project(&ws.project_id).is_some_and(|p| p.is_bot)
    });
    let ws = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    let mut primaries = nav
        .panes_for(&ws.id)
        .filter(|pane| crate::desk::workspace::is_primary(ws, pane));
    let pane = primaries.next()?;
    if primaries.next().is_some() {
        return None;
    }
    Some(Destination {
        workspace: ws.id.clone(),
        pane: pane.id.clone(),
    })
}
