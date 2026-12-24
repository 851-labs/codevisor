use crate::profile::ServerState;
use desktop_core::navigation::{Navigation, Workspace};
use std::collections::{HashMap, HashSet};

#[derive(Default)]
pub(super) struct Tree<'a> {
    pub roots: Vec<&'a Workspace>,
    pub archived: Vec<&'a Workspace>,
    children: HashMap<&'a str, Vec<&'a Workspace>>,
    quiet: HashSet<&'a str>,
}

struct Link<'a> {
    parent: &'a str,
    quiet: bool,
    when: &'a str,
}

impl<'a> Tree<'a> {
    pub fn new(nav: &'a Navigation, state: &ServerState) -> Self {
        let mut tree = Self::default();
        let bots: HashSet<_> = nav
            .projects
            .iter()
            .filter(|p| p.is_bot)
            .map(|p| p.id.as_str())
            .collect();
        let mut shown = HashSet::new();
        for ws in &nav.workspaces {
            if !bots.contains(ws.project_id.as_str()) {
                if ws.is_archived {
                    tree.archived.push(ws);
                } else {
                    shown.insert(ws.id.as_str());
                }
            }
        }
        tree.archived.sort_by_cached_key(|ws| ws.archive_sort_key());
        let links = parent_links(nav);
        let mut parents = HashMap::new();
        let mut hidden = HashSet::new();
        for (&id, link) in &links {
            if !shown.contains(id) {
                continue;
            }
            if link.quiet {
                tree.quiet.insert(id);
            }
            if shown.contains(link.parent)
                && (link.quiet || !state.pinned.contains(id) || state.pinned.contains(link.parent))
            {
                parents.insert(id, link.parent);
            }
            if link.quiet && state.selected.as_deref() != Some(id) {
                hidden.insert(id);
            }
        }
        for id in cyclic(&parents) {
            parents.remove(id);
            hidden.remove(id);
        }
        for ws in &nav.workspaces {
            let id = ws.id.as_str();
            if !shown.contains(id) || hidden.contains(id) {
                continue;
            }
            let mut parent = parents.get(id);
            while let Some(p) = parent.filter(|p| hidden.contains(**p)) {
                parent = parents.get(p);
            }
            if let Some(p) = parent {
                tree.children.entry(p).or_default().push(ws);
            } else {
                tree.roots.push(ws);
            }
        }
        tree
    }

    pub fn can_pin(&self, id: &str) -> bool {
        !self.quiet.contains(id)
    }

    pub fn rows(&self, roots: &[&'a Workspace]) -> Vec<(&'a Workspace, usize)> {
        let mut stack: Vec<_> = roots.iter().rev().map(|w| (*w, 0)).collect();
        let mut rows = Vec::new();
        while let Some((ws, depth)) = stack.pop() {
            rows.push((ws, depth));
            if let Some(kids) = self.children.get(ws.id.as_str()) {
                stack.extend(kids.iter().rev().map(|w| (*w, depth + 1)));
            }
        }
        rows
    }
}

fn parent_links(nav: &Navigation) -> HashMap<&str, Link<'_>> {
    let mut links = HashMap::new();
    let workspaces: HashMap<_, _> = nav.workspaces.iter().map(|w| (w.id.as_str(), w)).collect();
    let mut by_session: HashMap<_, _> = nav
        .sessions
        .iter()
        .filter_map(|s| Some((s.id.as_str(), s.workspace_id.as_deref()?)))
        .collect();
    for p in &nav.panes {
        if let Some(id) = p.session_id() {
            by_session.insert(id, &p.workspace_id);
        }
    }
    for s in nav.sessions.iter().filter(|s| !s.is_detached) {
        let created = s
            .created_by_agent_id
            .as_deref()
            .zip(s.created_by_agent_machine_id.as_deref());
        let forked = s
            .forked_from_agent_id
            .as_deref()
            .zip(s.forked_from_agent_machine_id.as_deref());
        let Some((source, machine)) = created.or(forked) else {
            continue;
        };
        let (Some(&child), Some(&parent)) = (by_session.get(s.id.as_str()), by_session.get(source))
        else {
            continue;
        };
        if child == parent
            || !workspaces
                .get(parent)
                .is_some_and(|p| p.server_id == machine)
        {
            continue;
        }
        if links
            .get(child)
            .is_none_or(|l: &Link<'_>| s.created_at.as_str() < l.when)
        {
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

fn cyclic<'a>(parents: &HashMap<&'a str, &'a str>) -> Vec<&'a str> {
    let mut done = HashSet::new();
    let mut cycles = Vec::new();
    for &start in parents.keys() {
        if done.contains(start) {
            continue;
        }
        let mut path = Vec::new();
        let mut node = start;
        while let Some(&parent) = parents.get(node) {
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
