use super::*;

struct Host {
    nav: Navigation,
    state: ServerState,
    sections: Sections,
    machine: Machine,
}

impl Host {
    fn new(id: &str, count: usize) -> Self {
        let (mut nav, state, _, mut machine) = fixture(count);
        machine.id = id.into();
        machine.name = format!("{id} machine");
        for ws in &mut nav.workspaces {
            ws.server_id = id.into();
        }
        Self {
            nav,
            state,
            machine,
            sections: Sections::default(),
        }
    }
    fn source(&self) -> Source<'_> {
        Source {
            machine: &self.machine,
            nav: &self.nav,
            state: &self.state,
            sections: &self.sections,
        }
    }
    fn list<'a>(&'a self, other: &'a Self) -> Listing<'a> {
        Listing::fleet(&[self.source(), other.source()], &self.state, Some(PAGE))
    }
}

#[test]
fn choosing_flat_is_distinct_from_automatic_grouping_as_the_fleet_changes() {
    let mut home = Host::new("mac", 2);
    let linux = Host::new("linux", 2);
    assert_eq!(home.state.effective_grouping(1), Grouping::Flat);
    let list = home.list(&linux);
    assert_eq!(
        list.groups
            .iter()
            .map(|g| g.title.as_str())
            .collect::<Vec<_>>(),
        ["Machines", "linux machine", "mac machine"]
    );
    home.state.grouping_explicit = true;
    let list = home.list(&linux);
    assert_eq!(list.groups.len(), 1);
    assert_eq!(
        list.destinations()
            .into_iter()
            .map(tree::key)
            .collect::<Vec<_>>(),
        [("linux", "0"), ("mac", "0"), ("linux", "1"), ("mac", "1")]
    );
    assert_eq!(home.state.effective_grouping(1), Grouping::Flat);
}

#[test]
fn colliding_workspace_ids_keep_their_own_pin_and_selection_and_do_not_share_membership() {
    let mut home = Host::new("mac", 3);
    let mut peer = Host::new("linux", 3);
    home.sections = fixture(0).2;
    home.state.selected = Some("1".into());
    home.state.collapsed.insert(Id::List.key());
    peer.state.pinned.insert("1".into());
    let list = home.list(&peer);
    assert_eq!(tree::key(list.groups[0].roots[0]), ("linux", "1"));
    assert!(list.groups[1].roots.is_empty());
    let main = list.groups.last().unwrap();
    let visible = list.visible_rows(main, home.state.selected.as_deref());
    assert_eq!(visible.len(), 1);
    assert_eq!(tree::key(visible[0].0), ("mac", "1"));
    assert_eq!(list.destinations().len(), 6);
}

#[test]
fn repository_title_uses_the_primary_checkout_and_non_git_and_scratch_folders_stay_separate() {
    let mut mac = Host::new("mac", 2);
    let mut linux = Host::new("linux", 2);
    mac.state.grouping = Grouping::Project;
    for host in [&mut mac, &mut linux] {
        let project = &mut host.nav.projects[0];
        project.name = host.machine.id.clone();
        project.repo_key = Some("org/app".into());
        host.nav.projects[1].is_scratch = true;
        host.nav.projects[1].repo_key = Some("org/app".into());
    }
    mac.nav.projects[0].created_at = "2024-01-01".into();
    linux.nav.projects[0].created_at = "2026-01-01".into();
    let list = mac.list(&linux);
    assert_eq!(list.groups.len(), 4);
    assert_eq!(list.groups[1].title, "mac");
    assert_eq!(list.groups[1].roots.len(), 2);
    assert_eq!(list.groups[2].id.key(), "project:project|linux|q");
    assert_eq!(list.groups[3].id.key(), "project:project|mac|q");
    mac.state.group_order = vec![list.groups[3].id.key(), list.groups[2].id.key()];
    let reordered = mac.list(&linux);
    assert_eq!(reordered.groups[1].id.key(), "project:project|mac|q");
    assert_eq!(reordered.groups[2].id.key(), "project:project|linux|q");
    mac.nav.projects[1].is_scratch = false;
    linux.nav.projects[1].is_scratch = false;
    mac.nav.projects[1].repo_key = None;
    linux.nav.projects[1].repo_key = None;
    assert_eq!(mac.list(&linux).groups.len(), 4);
}

#[test]
fn child_links_name_the_parent_machine_and_detach_without_losing_any_sibling() {
    let mut host = Host::new("host", 2);
    host.state.grouping_explicit = true;
    let mut peer = Host::new("peer", 2);
    peer.nav.sessions[0].forked_from_agent_id = Some("s1".into());
    peer.nav.sessions[0].forked_from_agent_machine_id = Some("host".into());
    let rows = |peer: &Host| {
        let list = host.list(peer);
        list.tree
            .rows(&list.tree.roots)
            .into_iter()
            .map(|(w, d)| (format!("{}/{}", w.server_id, w.id), d))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        rows(&peer),
        [
            ("host/0".into(), 0),
            ("host/1".into(), 0),
            ("peer/0".into(), 1),
            ("peer/1".into(), 0)
        ]
    );
    peer.nav.sessions[0].is_detached = true;
    assert!(rows(&peer).iter().all(|(_, d)| *d == 0));
    peer.nav.workspaces[0].server_id = "host".into();
    assert_eq!(host.list(&peer).destinations().len(), 3);
}

#[test]
fn cross_machine_drags_take_the_revision_from_the_source_and_match_the_exact_anchor() {
    let mut host = Host::new("host", 1);
    host.state.grouping_explicit = true;
    let mut peer = Host::new("peer", 2);
    peer.nav.workspaces[0].sidebar_position = Some("2111111111111111".into());
    peer.nav.workspaces[1].sidebar_position = Some("3111111111111111".into());
    peer.nav.workspaces[1].id = uuid::Uuid::from_u128(41).to_string();
    peer.nav.workspaces[1].sidebar_order_revision = Some(42);
    let list = host.list(&peer);
    let change = order(
        &peer.nav.workspaces[1],
        &list.groups[0],
        ("host", "0"),
        true,
    )
    .unwrap()
    .unwrap();
    assert_eq!(change.revision, 42);
    assert_eq!(change.workspace, peer.nav.workspaces[1].id);
    assert!(
        change.position.as_str() > "1111111111110001"
            && change.position.as_str() < "2111111111111111"
    );
    assert!(
        order(
            &peer.nav.workspaces[1],
            &list.groups[0],
            ("peer", "0"),
            true
        )
        .unwrap()
        .is_none()
    );
}

#[test]
fn archive_pagination_uses_only_the_selection_on_the_active_machine() {
    let mut host = Host::new("host", 1);
    let mut peer = Host::new("peer", 1);
    host.state.selected = Some("0".into());
    host.nav.workspaces[0].is_archived = true;
    peer.nav.workspaces[0].is_archived = true;
    peer.nav.workspaces[0].archived_at = Some("2026-10-22T00:00:00Z".into());
    host.nav.workspaces[0].archived_at = Some("2026-10-21T00:00:00Z".into());
    let list = Listing::fleet(&[host.source(), peer.source()], &host.state, Some(1));
    assert_eq!(list.groups.last().unwrap().roots.len(), 2);
    assert!(list.destinations().is_empty());
}
