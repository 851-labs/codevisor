use super::*;
use crate::{desk::pending::PendingRow, profile::ServerState};
use desktop_core::{
    navigation::{Machine, Navigation, Session},
    sections::Sections,
};
use groups::{
    PAGE, Source,
    tests::{connection, pending},
};
use serde_json::json;

struct Host {
    connection: ConnectionId,
    machine: Machine,
    nav: Navigation,
    state: ServerState,
    sections: Sections,
}

impl Host {
    fn new(id: &str) -> Self {
        Self {
            connection: connection(),
            machine: serde_json::from_value(json!({
                "id": id, "name": id, "platform": "linux", "version": "1"
            }))
            .unwrap(),
            nav: Navigation::default(),
            state: ServerState::default(),
            sections: Sections::default(),
        }
    }

    fn workspace(&mut self, id: &str, rank: u8, parent: Option<tree::Key<'_>>) -> Row {
        let ws: Workspace = serde_json::from_value(json!({
            "id": id, "serverId": self.machine.id, "projectId": "project", "name": id,
            "handle": id, "isArchived": false, "createdAt": "2026-01-01T00:00:00Z",
            "sidebarPosition": format!("{rank:013x}"), "sidebarOrderRevision": rank + 10
        }))
        .unwrap();
        let mut session: Session = serde_json::from_value(json!({
            "id": format!("chat-{id}"), "workspaceId": id, "projectId": "project",
            "title": id, "harnessId": "test", "createdAt": ws.created_at
        }))
        .unwrap();
        if let Some((server, parent)) = parent {
            session.forked_from_agent_machine_id = Some(server.into());
            session.forked_from_agent_id = Some(format!("chat-{parent}"));
        }
        let row = Row::new(self.connection, &ws, None);
        self.nav.workspaces.push(ws);
        self.nav.sessions.push(session);
        row
    }

    fn source(&self) -> Source<'_> {
        Source {
            machine: &self.machine,
            local: None,
            sandbox: None,
            state: &self.state,
            nav: &self.nav,
            sections: &self.sections,
        }
    }

    fn listing(&self, pending: Vec<PendingRow>) -> Listing<'_> {
        Listing::build(
            &self.nav,
            &self.state,
            &self.sections,
            &self.machine,
            Some(PAGE),
            pending,
        )
    }
}

#[test]
fn a_nested_move_uses_only_visible_direct_siblings_and_the_movers_revision() {
    let mut host = Host::new("host");
    let parent = host.workspace("parent", 1, None);
    let under = Some(("host", "parent"));
    let a = host.workspace("a", 2, under);
    let grandchild = host.workspace("deep", 3, Some(("host", "a")));
    host.workspace("draft", 4, under);
    let root = host.workspace("root", 5, None);
    let b = host.workspace("b", 8, under);
    let c = host.workspace("c", 12, under);
    host.state.pinned = ["parent".into(), "c".into()].into();
    let mut draft = pending("host", 1);
    draft.workspace = Some("draft".into());
    let list = host.listing(vec![draft]);

    let moved = order(&list, &c, &parent, &a, true).unwrap().unwrap();
    assert_eq!(moved.workspace, "c");
    assert_eq!(
        moved.body(),
        json!({
            "sidebarOrder": {"position": "00000000000059638", "expectedRevision": 22}
        })
    );
    for invalid in [&root, &grandchild, &parent, &c] {
        assert!(order(&list, &c, &parent, invalid, false).unwrap().is_none());
    }
    assert!(order(&list, &root, &parent, &a, true).unwrap().is_none());
    assert!(order(&list, &c, &parent, &b, true).unwrap().is_none());
    assert!(order(&list, &a, &parent, &b, false).unwrap().is_none());
}

#[test]
fn matching_ids_on_three_machines_keep_the_parent_anchor_and_mover_distinct() {
    let mut home = Host::new("home");
    let mut peer = Host::new("peer");
    let mut other = Host::new("other");
    let parent = home.workspace("parent", 1, None);
    let unrelated = peer.workspace("parent", 3, None);
    let under = Some(("home", "parent"));
    let first = home.workspace("shared", 2, under);
    let middle = peer.workspace("shared", 6, under);
    let last = other.workspace("shared", 12, under);
    let list = Listing::fleet(
        &[home.source(), peer.source(), other.source()],
        &home.state,
        Some(PAGE),
        Vec::new(),
    );

    let moved = order(&list, &last, &parent, &first, true).unwrap().unwrap();
    assert_eq!(moved.revision, 22);
    assert!(moved.position.as_str() > "0000000000002" && moved.position.as_str() < "0000000000006");
    let head = order(&list, &last, &parent, &first, false)
        .unwrap()
        .unwrap();
    assert!(head.position.as_str() < "0000000000002");
    let tail = order(&list, &first, &parent, &last, true).unwrap().unwrap();
    assert!(tail.position.as_str() > "000000000000c");
    assert_eq!(tail.revision, 12);
    assert!(
        order(&list, &last, &parent, &middle, true)
            .unwrap()
            .is_none()
    );
    assert!(
        order(&list, &last, &unrelated, &first, true)
            .unwrap()
            .is_none()
    );
}

#[test]
fn revealing_a_quiet_parent_changes_which_rows_are_siblings_even_in_a_collapsed_group() {
    let mut host = Host::new("host");
    let parent = host.workspace("parent", 1, None);
    let quiet = host.workspace("quiet", 2, None);
    host.nav.sessions[1].created_by_agent_id = Some("chat-parent".into());
    host.nav.sessions[1].created_by_agent_machine_id = Some("host".into());
    let child = host.workspace("child", 3, Some(("host", "quiet")));
    let fork = host.workspace("fork", 4, Some(("host", "parent")));
    let list = host.listing(Vec::new());
    assert_eq!(
        list.tree.parent(("host", "child")).map(tree::key),
        Some(("host", "parent"))
    );
    assert!(list.tree.parent(("host", "quiet")).is_none());
    assert!(
        order(&list, &child, &parent, &fork, true)
            .unwrap()
            .is_some()
    );

    host.state.selected = Some("quiet".into());
    let list = host.listing(Vec::new());
    assert_eq!(
        list.tree.parent(("host", "child")).map(tree::key),
        Some(("host", "quiet"))
    );
    assert!(
        order(&list, &child, &parent, &fork, true)
            .unwrap()
            .is_none()
    );
    assert!(
        order(&list, &quiet, &parent, &fork, true)
            .unwrap()
            .is_some()
    );

    host.state.collapsed.insert(Id::List.key());
    let list = host.listing(Vec::new());
    assert_eq!(
        list.tree.parent(("host", "quiet")).map(tree::key),
        Some(("host", "parent"))
    );
    assert!(
        order(&list, &quiet, &parent, &fork, true)
            .unwrap()
            .is_none()
    );
}

#[test]
fn pending_replacements_detachment_and_pin_promotion_cancel_a_drop() {
    let mut host = Host::new("host");
    let parent = host.workspace("parent", 1, None);
    let a = host.workspace("a", 2, Some(("host", "parent")));
    let b = host.workspace("b", 3, Some(("host", "parent")));
    let plan =
        |host: &Host, pending| order(&host.listing(pending), &b, &parent, &a, false).unwrap();
    assert!(plan(&host, vec![]).is_some());
    for id in ["a", "b", "parent"] {
        let mut draft = pending("host", 1);
        draft.workspace = Some(id.into());
        assert!(plan(&host, vec![draft]).is_none());
    }
    host.nav.sessions[1].is_detached = true;
    assert!(plan(&host, vec![]).is_none());
    host.nav.sessions[1].is_detached = false;
    host.state.pinned.insert("b".into());
    assert!(host.listing(vec![]).tree.parent(("host", "b")).is_none());
    assert!(plan(&host, vec![]).is_none());
}

#[test]
fn a_tied_gap_does_not_produce_an_order() {
    let mut host = Host::new("host");
    let parent = host.workspace("parent", 1, None);
    let under = Some(("host", "parent"));
    let a = host.workspace("a", 2, under);
    host.workspace("b", 2, under);
    let c = host.workspace("c", 3, under);
    assert!(order(&host.listing(Vec::new()), &c, &parent, &a, true).is_err());
}
