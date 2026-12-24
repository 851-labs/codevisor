use super::{Checkout, Navigation, Session, Workspace};
use crate::sync::valid_id;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AgentCheckout<'a> {
    pub root: &'a str,
    pub id: Option<&'a str>,
}

impl Navigation {
    pub fn agent_checkout<'a>(&'a self, server: &str, session: &str) -> Option<AgentCheckout<'a>> {
        let chat = unique(&self.sessions, session, |s| &s.id)?;
        if !valid_id(server)
            || chat.server_id.as_deref() != Some(server)
            || chat.is_archived
            || chat.is_detached
        {
            return None;
        }
        unique(&self.projects, &chat.project_id, |p| &p.id)?;

        let checkout = match chat.checkout_id.as_deref() {
            Some(id) => self.verified_checkout(server, chat, id)?,
            None => self.checkout_at_cwd(server, chat)?,
        };
        self.matches_workspace(server, chat, checkout)
            .then_some(checkout)
    }

    fn checkout_at_cwd<'a>(&'a self, server: &str, chat: &'a Session) -> Option<AgentCheckout<'a>> {
        let root = chat.cwd.as_deref().filter(|path| valid_root(path))?;
        let mut candidates = self.checkouts.iter().filter(|item| {
            item.server_id.as_deref() == Some(server)
                && (same_path(&item.path, root) || same_worktree(item, chat))
        });
        let Some(item) = candidates.next() else {
            if self
                .checkouts
                .iter()
                .any(|item| same_path(&item.path, root))
            {
                return None;
            }
            return Some(AgentCheckout { root, id: None });
        };
        if candidates.next().is_some() {
            return None;
        }
        self.verified_checkout(server, chat, &item.id)
    }

    fn verified_checkout<'a>(
        &'a self,
        server: &str,
        chat: &Session,
        id: &str,
    ) -> Option<AgentCheckout<'a>> {
        let item = unique(&self.checkouts, id, |c| &c.id)?;
        if !matches_session(item, server, chat) {
            return None;
        }
        if self.checkouts.iter().any(|other| {
            other.id != item.id
                && other.retired_at.is_none()
                && other.server_id.as_deref() == Some(server)
                && same_path(&other.path, &item.path)
        }) {
            return None;
        }
        Some(AgentCheckout {
            root: &item.path,
            id: Some(&item.id),
        })
    }

    fn matches_workspace(&self, server: &str, chat: &Session, checkout: AgentCheckout<'_>) -> bool {
        let mut assigned = chat.workspace_id.as_deref();
        let mut panes = self.panes.iter().filter(|pane| {
            pane.session_id()
                .is_some_and(|id| id.eq_ignore_ascii_case(&chat.id))
        });
        if let Some(pane) = panes.next() {
            if panes.next().is_some()
                || unique(&self.panes, &pane.id, |p| &p.id).is_none()
                || pane
                    .resource_server_id
                    .as_deref()
                    .is_some_and(|id| id != server)
                || assigned.is_some_and(|id| !id.eq_ignore_ascii_case(&pane.workspace_id))
                || pane
                    .checkout_id
                    .as_deref()
                    .is_some_and(|id| !checkout.matches_id(id))
            {
                return false;
            }
            assigned = Some(&pane.workspace_id);
        }

        for ws in self.workspaces.iter().filter(|ws| {
            ws.main_session_id
                .as_deref()
                .is_some_and(|id| id.eq_ignore_ascii_case(&chat.id))
        }) {
            if assigned.is_some_and(|id| !id.eq_ignore_ascii_case(&ws.id)) {
                return false;
            }
            assigned = Some(&ws.id);
        }
        let Some(id) = assigned else { return true };
        let Some(ws) = unique(&self.workspaces, id, |w| &w.id) else {
            return false;
        };
        !ws.is_archived
            && ws.server_id == server
            && ws.project_id.eq_ignore_ascii_case(&chat.project_id)
            && checkout.consistent_with(ws)
    }
}

impl AgentCheckout<'_> {
    fn matches_id(&self, id: &str) -> bool {
        self.id.is_some_and(|own| own.eq_ignore_ascii_case(id))
    }

    fn consistent_with(&self, ws: &Workspace) -> bool {
        match (
            ws.default_checkout_id.as_deref(),
            ws.root_directory.as_deref(),
        ) {
            (Some(id), Some(root)) => self.matches_id(id) == same_path(self.root, root),
            _ => true,
        }
    }
}

fn unique<'a, T>(rows: &'a [T], id: &str, key: impl Fn(&T) -> &str) -> Option<&'a T> {
    if !valid_id(id) {
        return None;
    }
    let mut rows = rows.iter().filter(|row| key(row).eq_ignore_ascii_case(id));
    let row = rows.next()?;
    rows.next().is_none().then_some(row)
}

fn matches_session(item: &Checkout, server: &str, chat: &Session) -> bool {
    item.server_id.is_some()
        && item.project_id.is_some()
        && item.belongs_to(server, &chat.project_id)
        && valid_root(&item.path)
        && chat
            .cwd
            .as_deref()
            .is_none_or(|cwd| same_path(&item.path, cwd))
        && chat
            .worktree_name
            .as_ref()
            .is_none_or(|name| item.worktree_name.as_ref() == Some(name))
}

fn same_worktree(item: &Checkout, chat: &Session) -> bool {
    chat.worktree_name.is_some()
        && item.worktree_name == chat.worktree_name
        && item
            .project_id
            .as_deref()
            .is_some_and(|id| id.eq_ignore_ascii_case(&chat.project_id))
}

fn windows(path: &str) -> bool {
    matches!(path.as_bytes(), [drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic())
}

fn valid_root(path: &str) -> bool {
    let windows = windows(path);
    (windows || path.starts_with('/') && !path.starts_with("//"))
        && path.trim() == path
        && !path.contains(char::is_control)
        && !path
            .split(|c| c == '/' || windows && c == '\\')
            .any(|part| matches!(part, "." | ".."))
}

fn same_path(left: &str, right: &str) -> bool {
    let normalized = |byte: u8| match byte {
        b'\\' => b'/',
        byte => byte.to_ascii_lowercase(),
    };
    left == right
        || windows(left)
            && left
                .bytes()
                .map(normalized)
                .eq(right.bytes().map(normalized))
}

#[cfg(test)]
mod tests;
