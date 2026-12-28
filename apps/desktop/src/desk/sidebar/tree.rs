use crate::profile::ServerState;
use desktop_core::navigation::{Navigation, Workspace};
use std::collections::{HashMap, HashSet};

pub(super) type Key<'a> = (&'a str, &'a str);

pub(super) fn key(ws: &Workspace) -> Key<'_> {
    (&ws.server_id, &ws.id)
}

#[derive(Default)]
pub(super) struct Tree<'a> {
    pub roots: Vec<&'a Workspace>,
    pub archived: Vec<&'a Workspace>,
    parents: HashMap<Key<'a>, &'a Workspace>,
    children: HashMap<Key<'a>, Vec<&'a Workspace>>,
    quiet: HashSet<Key<'a>>,
}

struct Link<'a> {
    parent: Key<'a>,
    quiet: bool,
    when: &'a str,
}

type Source<'a, 's> = (&'a str, &'a Navigation, &'s ServerState);

impl<'a> Tree<'a> {
    #[cfg(test)]
    pub fn new(nav: &'a Navigation, state: &ServerState) -> Self {
        let id = nav
            .workspaces
            .first()
            .map_or("", |ws| ws.server_id.as_str());
        Self::build(
            &[(id, nav, state)],
            state.selected.as_deref().map(|w| (id, w)),
        )
    }

    pub fn build(sources: &[Source<'a, '_>], selected: Option<Key<'_>>) -> Self {
        let mut tree = Self::default();
        let mut active = Vec::new();
        let mut pinned = HashSet::new();
        for &(machine, nav, state) in sources {
            let bots: HashSet<_> = nav
                .projects
                .iter()
                .filter(|p| p.is_bot)
                .map(|p| p.id.as_str())
                .collect();
            let mut seen = HashSet::new();
            for ws in &nav.workspaces {
                if ws.server_id != machine || !seen.insert(ws.id.as_str()) {
                    continue;
                }
                if ws.is_archived {
                    tree.archived.push(ws);
                } else if !bots.contains(ws.project_id.as_str()) {
                    if state.pinned.contains(&ws.id) {
                        pinned.insert(key(ws));
                    }
                    active.push(ws);
                }
            }
        }
        if sources.len() > 1 {
            active.sort_by(|a, b| a.sidebar_order(b));
        }
        tree.archived
            .sort_by_cached_key(|ws| (ws.archive_sort_key(), ws.server_id.as_str()));

        let links = parent_links(sources);
        let shown: HashMap<_, _> = active.iter().map(|&ws| (key(ws), ws)).collect();
        let mut parents = HashMap::new();
        let mut hidden = HashSet::new();
        for (&id, link) in &links {
            if !shown.contains_key(&id) {
                continue;
            }
            if shown.contains_key(&link.parent) {
                parents.insert(id, link.parent);
            }
            if link.quiet {
                tree.quiet.insert(id);
                if selected != Some(id) {
                    hidden.insert(id);
                }
            }
        }

        pinned.retain(|&(server, id)| tree.can_pin(server, id));
        parents.retain(|id, parent| !pinned.contains(id) || pinned.contains(parent));
        for id in cyclic(&parents) {
            parents.remove(&id);
            hidden.remove(&id);
        }

        for ws in active {
            let id = key(ws);
            if hidden.contains(&id) {
                continue;
            }
            let mut parent = parents.get(&id);
            while let Some(p) = parent.filter(|p| hidden.contains(*p)) {
                parent = parents.get(p);
            }
            if let Some(p) = parent {
                tree.parents.insert(id, shown[p]);
                tree.children.entry(*p).or_default().push(ws);
            } else {
                tree.roots.push(ws);
            }
        }
        tree
    }

    pub fn parent(&self, child: Key<'_>) -> Option<&'a Workspace> {
        self.parents.get(&child).copied()
    }

    pub fn is_root(&self, server: &str, id: &str) -> bool {
        self.roots.iter().any(|ws| key(ws) == (server, id))
    }

    pub fn can_pin(&self, server: &str, id: &str) -> bool {
        !self.quiet.contains(&(server, id))
    }

    pub fn rows(&self, roots: &[&'a Workspace]) -> Vec<(&'a Workspace, usize)> {
        let mut stack: Vec<_> = roots.iter().rev().map(|w| (*w, 0)).collect();
        let mut rows = Vec::new();
        while let Some((ws, depth)) = stack.pop() {
            rows.push((ws, depth));
            if let Some(kids) = self.children.get(&key(ws)) {
                stack.extend(kids.iter().rev().map(|w| (*w, depth + 1)));
            }
        }
        rows
    }
}

fn parent_links<'a>(sources: &[Source<'a, '_>]) -> HashMap<Key<'a>, Link<'a>> {
    let mut links = HashMap::new();
    let mut by_session = HashMap::new();
    for &(machine, nav, _) in sources {
        for s in &nav.sessions {
            if let Some(ws) = s.workspace_id.as_deref() {
                by_session.insert((machine, s.id.as_str()), (machine, ws));
            }
        }
        for p in &nav.panes {
            if let Some(id) = p.session_id()
                && p.resource_server_id
                    .as_deref()
                    .is_none_or(|server| server == machine)
            {
                by_session.insert((machine, id), (machine, p.workspace_id.as_str()));
            }
        }
    }
    for &(machine, nav, _) in sources {
        for s in nav.sessions.iter().filter(|s| !s.is_detached) {
            let created = s
                .created_by_agent_machine_id
                .as_deref()
                .zip(s.created_by_agent_id.as_deref());
            let forked = s
                .forked_from_agent_machine_id
                .as_deref()
                .zip(s.forked_from_agent_id.as_deref());
            let Some(source) = created.or(forked) else {
                continue;
            };
            let (Some(&child), Some(&parent)) = (
                by_session.get(&(machine, s.id.as_str())),
                by_session.get(&source),
            ) else {
                continue;
            };
            if child == parent
                || links
                    .get(&child)
                    .is_some_and(|l: &Link<'_>| l.when <= s.created_at.as_str())
            {
                continue;
            }
            links.insert(
                child,
                Link {
                    parent,
                    quiet: created.is_some(),
                    when: &s.created_at,
                },
            );
        }
    }
    links
}

fn cyclic<'a>(parents: &HashMap<Key<'a>, Key<'a>>) -> Vec<Key<'a>> {
    let mut done = HashSet::new();
    let mut cycles = Vec::new();
    for &start in parents.keys() {
        if done.contains(&start) {
            continue;
        }
        let mut path = Vec::new();
        let mut node = start;
        while let Some(&parent) = parents.get(&node) {
            if !done.insert(node) {
                if let Some(i) = path.iter().position(|&p| p == node) {
                    cycles.extend_from_slice(&path[i..]);
                }
                break;
            }
            path.push(node);
            node = parent;
        }
    }
    cycles
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn archived_helper_shares_a_project_with_its_hidden_live_bot_home() {
        let mut nav = crate::desk::archived::archived_helper();
        let state = ServerState::default();
        let tree = Tree::new(&nav, &state);
        assert!(tree.roots.is_empty());
        assert_eq!(
            tree.archived
                .iter()
                .map(|ws| ws.id.as_str())
                .collect::<Vec<_>>(),
            ["workspace"]
        );
        assert!(
            Tree::build(&[("other", &nav, &state)], None)
                .archived
                .is_empty()
        );
        nav.workspaces[1].is_archived = false;
        nav.sessions[1].is_archived = false;
        let tree = Tree::new(&nav, &state);
        assert!(tree.roots.is_empty() && tree.archived.is_empty());
    }

    #[test]
    fn archives_use_creation_time_when_missing_and_break_equal_instants_by_id() {
        let mut nav = Navigation::default();
        for (id, archived, created) in [
            (
                "c",
                Some("2026-01-02T01:00:00+01:00"),
                "2026-01-01T00:00:00Z",
            ),
            ("d", Some("2026-01-04T00:00:00Z"), "2026-01-01T00:00:00Z"),
            ("b", Some("2026-01-02T00:00:00Z"), "2025-12-31T00:00:00Z"),
            ("a", None, "2026-01-03T00:00:00Z"),
        ] {
            nav.workspaces.push(
                serde_json::from_value(json!({
                    "id": id, "serverId": "host", "projectId": "project", "name": id,
                    "handle": id, "isArchived": true, "archivedAt": archived, "createdAt": created
                }))
                .unwrap(),
            );
        }

        let tree = Tree::new(&nav, &ServerState::default());

        assert_eq!(
            tree.archived
                .iter()
                .map(|ws| ws.id.as_str())
                .collect::<Vec<_>>(),
            ["d", "a", "b", "c"]
        );
    }
}
