use desktop_core::navigation::{Navigation, Session};
use desktop_notifications::ChatAttentionKind;
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(in crate::desk) enum Origin {
    Snapshot,
    Live,
}

#[derive(Debug, PartialEq, Eq)]
pub(in crate::desk) enum Change {
    Clear(String),
    Announce(String, ChatAttentionKind),
}

fn noteworthy(s: &Session) -> bool {
    s.action_required || s.has_unread_error || s.unread_count > 0
}

fn edge(old: &Session, new: &Session) -> Option<ChatAttentionKind> {
    if (new.action_required && !old.action_required)
        || (new.has_unread_error && !old.has_unread_error)
    {
        return Some(ChatAttentionKind::ActionRequired);
    }
    if new.unread_count > 0
        && old.unread_count == 0
        && new.latest_attention_sequence? > old.latest_attention_sequence?
    {
        return Some(ChatAttentionKind::Finished);
    }
    None
}

fn owner(s: &Session, machine: &str) -> bool {
    s.server_id.as_deref().is_none_or(|id| id == machine)
}

pub(super) fn available<'a>(machine: &str, nav: &'a Navigation, id: &str) -> Option<&'a Session> {
    let mut chats = nav
        .sessions
        .iter()
        .filter(|session| session.id.eq_ignore_ascii_case(id));
    let chat = chats.next()?;
    if !owner(chat, machine) || chat.is_archived || chats.next().is_some() {
        return None;
    }
    let mut workspaces = nav.workspaces.iter().filter(|ws| {
        chat.workspace_id
            .as_deref()
            .is_some_and(|workspace| ws.id.eq_ignore_ascii_case(workspace))
            || ws
                .main_session_id
                .as_deref()
                .is_some_and(|main| main.eq_ignore_ascii_case(id))
    });
    if workspaces
        .next()
        .is_some_and(|ws| ws.is_archived || ws.server_id != machine)
        || workspaces.next().is_some()
    {
        return None;
    }
    Some(chat)
}

pub(in crate::desk) fn changes(
    origin: Origin,
    machine: &str,
    before: &Navigation,
    updates: &[Session],
) -> Vec<Change> {
    if before.sessions.is_empty() || updates.is_empty() {
        return Vec::new();
    }
    let index = (updates.len() > 4).then(|| {
        before
            .sessions
            .iter()
            .filter_map(|s| Some((Uuid::try_parse(&s.id).ok()?, s)))
            .collect::<HashMap<_, _>>()
    });
    updates
        .iter()
        .filter_map(|new| {
            let id = Uuid::try_parse(&new.id).ok()?;
            let previous = match &index {
                Some(index) => *index.get(&id)?,
                None => before.session(&new.id)?,
            };
            if !owner(new, machine) || !owner(previous, machine) {
                return None;
            }
            if noteworthy(previous) && !noteworthy(new) {
                return Some(Change::Clear(new.id.clone()));
            }
            if origin == Origin::Snapshot {
                return None;
            }
            Some(Change::Announce(new.id.clone(), edge(previous, new)?))
        })
        .collect()
}

#[cfg(test)]
mod tests;
