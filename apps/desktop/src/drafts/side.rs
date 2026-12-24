#[cfg(test)]
mod tests;

use super::{Database, Drafts, LaunchDraft};
use desktop_chat::ComposerDraft;
use desktop_core::navigation::{Navigation, Pane, Session, Workspace};

pub(crate) fn side_storage(owner: &crate::profile::sidebar::Owner, workspace: &str) -> String {
    format!("\0side\0{}\0{workspace}", owner.pending_scope())
}

pub(crate) fn local_session<'a>(
    nav: &'a Navigation,
    server: &str,
    pane: &Pane,
    ws: &Workspace,
) -> Option<&'a Session> {
    let session = nav.session(pane.session_id()?)?;
    (pane.workspace_id == ws.id
        && ws.server_id == server
        && !ws.is_archived
        && pane.provider_id == "codevisor"
        && pane.pane_type == "chat"
        && pane
            .resource_server_id
            .as_deref()
            .is_none_or(|id| id == server)
        && session.server_id.as_deref() == Some(server)
        && session
            .workspace_id
            .as_deref()
            .is_some_and(|id| id.eq_ignore_ascii_case(&ws.id))
        && session.project_id.eq_ignore_ascii_case(&ws.project_id)
        && !session.is_archived
        && !nav.project(&ws.project_id).is_some_and(|p| p.is_bot))
    .then_some(session)
}

struct Target<'a> {
    storage: &'a str,
    legacy: &'a str,
    pane: &'a str,
    session: &'a str,
}

impl Target<'_> {
    fn take_previous(
        &self,
        data: &mut Database,
        in_use: impl Fn(&str) -> bool,
    ) -> Option<LaunchDraft> {
        let current = data.get(self.storage).and_then(|m| m.panes.get(self.pane));
        if current.is_some_and(|draft| draft.has_content() || !draft.is_reserved_for(self.session))
        {
            return None;
        }
        let candidate = {
            let mut candidates = [self.storage, self.legacy]
                .into_iter()
                .flat_map(|key| {
                    data.get(key)
                        .into_iter()
                        .flat_map(|m| m.panes.iter())
                        .map(move |(id, draft)| (key, id, draft))
                })
                .filter(|(_, id, draft)| {
                    draft.is_reserved_for(self.session)
                        && draft.has_content()
                        && (id.eq_ignore_ascii_case(self.pane) || !in_use(id))
                });
            let (key, id, _) = candidates.next()?;
            if candidates.next().is_some() {
                return None;
            }
            (key, id.clone())
        };
        data.get_mut(candidate.0)?.panes.remove(&candidate.1)
    }
}

impl Drafts {
    pub(crate) fn reassign_side(
        &self,
        storage: &str,
        previous: &str,
        pane: &str,
        reserved: &str,
    ) -> Option<String> {
        let mut next = None;
        self.pending.send_if_modified(|state| {
            if state.generation != self.generation {
                return false;
            }
            let Some(machine) = state.data.get_mut(storage) else {
                return false;
            };
            if machine.panes.contains_key(pane)
                || machine
                    .panes
                    .get(previous)
                    .and_then(LaunchDraft::unsent_reservation)
                    != Some(reserved)
            {
                return false;
            }
            let Some(mut draft) = machine.panes.remove(previous) else {
                return false;
            };
            draft.renew_reservation();
            next = draft.pending_session().map(str::to_owned);
            machine.panes.insert(pane.to_owned(), draft);
            state.revision += 1;
            state.flush = true;
            true
        });
        next
    }

    pub(crate) fn restore_side(
        &self,
        storage: &str,
        server: &str,
        pane: &Pane,
        session: &Session,
        nav: &Navigation,
    ) {
        let target = Target {
            storage,
            legacy: server,
            pane: &pane.id,
            session: &session.id,
        };
        self.pending.send_if_modified(|state| {
            if state.generation != self.generation {
                return false;
            }
            let Some(draft) = target.take_previous(&mut state.data, |id| nav.pane(id).is_some())
            else {
                return false;
            };
            state
                .data
                .entry(storage.into())
                .or_default()
                .panes
                .insert(pane.id.clone(), draft);
            state.revision += 1;
            state.flush = true;
            true
        });
    }

    pub(crate) fn continue_side(
        &self,
        storage: &str,
        pane: &str,
        machine: &str,
        session: &str,
        scope: &str,
    ) {
        self.pending.send_if_modified(|state| {
            if state.generation != self.generation {
                return false;
            }
            let Some(draft) = state.data.get(storage).and_then(|d| d.panes.get(pane)) else {
                return false;
            };
            if !draft.is_reserved_for(session) || draft.delivery_pending() {
                return false;
            }
            if draft.has_content() {
                if state
                    .data
                    .get(machine)
                    .is_some_and(|d| d.chats.contains_key(session))
                {
                    return false;
                }
                let follow_up = draft.follow_up(scope);
                save_follow_up(&mut state.data, machine, session, follow_up);
            }
            state.data.get_mut(storage).unwrap().panes.remove(pane);
            state.revision += 1;
            state.flush = true;
            true
        });
    }
}

fn save_follow_up(data: &mut Database, machine: &str, session: &str, draft: ComposerDraft) {
    if !draft.is_empty() {
        data.entry(machine.into())
            .or_default()
            .chats
            .insert(session.into(), draft);
    }
}
