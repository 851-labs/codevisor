use super::super::archive_message;
use desktop_core::navigation::{Navigation, Workspace};
use std::collections::HashSet;

#[derive(PartialEq, Eq, Hash)]
struct Worktree {
    id: String,
    path: Option<String>,
    name: String,
}

#[derive(PartialEq, Eq)]
pub(super) struct Impact {
    worktrees: HashSet<Worktree>,
    agents: HashSet<(Option<String>, String, String)>,
}

impl Impact {
    pub(super) fn capture<'a>(
        ws: &Workspace,
        host: &Navigation,
        fleet: impl Iterator<Item = &'a Navigation>,
    ) -> Self {
        let mut creators = HashSet::new();
        let mut checkouts = HashSet::new();
        let mut worktrees = HashSet::new();
        if let Some(id) = &ws.default_checkout_id {
            checkouts.insert(id.to_ascii_lowercase());
        }
        for chat in &host.sessions {
            if !chat
                .workspace_id
                .as_deref()
                .is_some_and(|id| id.eq_ignore_ascii_case(&ws.id))
                || chat
                    .server_id
                    .as_ref()
                    .is_some_and(|id| id != &ws.server_id)
            {
                continue;
            }
            creators.insert(chat.id.to_ascii_lowercase());
            if let Some(id) = &chat.checkout_id {
                checkouts.insert(id.to_ascii_lowercase());
            }
            if let Some(name) = &chat.worktree_name {
                worktrees.insert(Worktree {
                    id: chat.checkout_id.as_ref().unwrap_or(&chat.id).clone(),
                    path: chat.cwd.clone(),
                    name: name.clone(),
                });
            }
        }
        for checkout in &host.checkouts {
            if let Some(name) = &checkout.worktree_name
                && checkout.retired_at.is_none()
                && checkout
                    .server_id
                    .as_ref()
                    .is_none_or(|id| id == &ws.server_id)
                && checkouts.contains(&checkout.id.to_ascii_lowercase())
            {
                worktrees.insert(Worktree {
                    id: checkout.id.clone(),
                    path: Some(checkout.path.clone()),
                    name: name.clone(),
                });
            }
        }
        let agents = fleet
            .flat_map(|nav| &nav.sessions)
            .filter(|chat| {
                !chat.is_archived
                    && !chat.is_detached
                    && chat.created_by_agent_machine_id.as_ref() == Some(&ws.server_id)
                    && chat
                        .created_by_agent_id
                        .as_ref()
                        .is_some_and(|id| creators.contains(&id.to_ascii_lowercase()))
            })
            .map(|chat| {
                (
                    chat.server_id.clone(),
                    chat.id.clone(),
                    chat.created_at.clone(),
                )
            })
            .collect();
        Self { worktrees, agents }
    }

    pub(super) fn message(&self, workspace: &str, machine: &str, runner: bool) -> String {
        let mut message = archive_message(workspace, machine);
        if runner {
            message.push_str(" Archiving removes this sandbox. Push your changes and copy any ignored files you want to keep first.");
            return message;
        }
        if !self.agents.is_empty() {
            message.push_str(" This also archives its attached agents.");
        }
        if !self.worktrees.is_empty() || !self.agents.is_empty() {
            message.push_str(" Archiving removes unused worktrees. Copy any Git-ignored files you need elsewhere first. They won’t be restored.");
        }
        message
    }
}
