use super::*;

fn connection() -> ConnectionId {
    Client::new("http://127.0.0.1:4100", None)
        .unwrap()
        .connection_id()
}

fn connected(id: ConnectionId) -> Scope {
    Scope {
        machine: Some(id),
        projects: Some(id),
        peers: vec![("home".into(), id)],
    }
}

#[test]
fn closing_a_detail_retains_both_directions_on_the_same_connection() {
    let id = connection();
    let mut history = History::default();
    history.visit(Page::Tab(Projects));
    history.visit(Page::Project("checkout".into()));
    history.visit(Page::Tab(Plugins));
    history.visit(Page::Plugin("calendar".into()));
    assert!(history.travel(true) && history.travel(true));
    let saved = WindowNavigation::capture(&history, connected(id));
    let mut reopened = saved.restore(connected(id), false);
    assert_eq!(reopened.current, Page::Project("checkout".into()));
    assert!(reopened.travel(true));
    assert_eq!(reopened.current, Page::Tab(Projects));
    assert!(reopened.travel(false) && reopened.travel(false) && reopened.travel(false));
    assert_eq!(reopened.current, Page::Plugin("calendar".into()));
}

#[test]
fn replacement_machine_drops_details_and_repeated_tabs_in_both_directions() {
    let mut history = History::default();
    history.visit(Page::Tab(Plugins));
    history.visit(Page::Catalog);
    history.visit(Page::Plugin("private".into()));
    history.visit(Page::Harness("claude-code".into()));
    history.visit(Page::Tab(Projects));
    history.visit(Page::Project("checkout".into()));
    assert!(history.travel(true) && history.travel(true));
    let saved = WindowNavigation::capture(&history, connected(connection()));
    let restored = saved.restore(connected(connection()), false);
    assert_eq!(restored.current, Page::Tab(Harnesses));
    assert_eq!(restored.back, [Page::Tab(General), Page::Tab(Plugins)]);
    assert_eq!(restored.forward, [Page::Tab(Projects)]);
}

#[test]
fn replacement_peer_invalidates_only_project_details() {
    let home = connection();
    let scope = || {
        let mut scope = connected(home);
        scope.peers.push(("peer".into(), connection()));
        scope
    };
    let mut history = History::default();
    history.visit(Page::Harness("local".into()));
    history.visit(Page::Project("peer checkout".into()));
    let current = WindowNavigation::capture(&history, scope()).restore(scope(), false);
    assert_eq!(current.current, Page::Tab(Projects));
    assert_eq!(current.back.last(), Some(&Page::Harness("local".into())));
}

#[test]
fn local_project_routes_need_the_original_local_connection_even_when_disconnected() {
    let mut history = History::default();
    history.visit(Page::Project("checkout".into()));
    let local = |id| Scope {
        projects: Some(id),
        ..Scope::default()
    };
    let original = connection();
    let restore = |next| {
        WindowNavigation::capture(&history, local(original))
            .restore(next, false)
            .current
    };
    assert_eq!(restore(local(original)), history.current);
    assert_eq!(restore(local(connection())), Page::Tab(Projects));
    assert_eq!(restore(Scope::default()), Page::Tab(Projects));
}

#[test]
fn disabled_voice_and_native_scans_never_reopen_automatically() {
    let mut history = History::default();
    history.visit(Page::Tab(Shortcuts));
    history.visit(Page::Native);
    history.visit(Page::Tab(Voice));
    let id = connection();
    let restored = WindowNavigation::capture(&history, connected(id)).restore(connected(id), false);
    assert_eq!(restored.current, Page::Tab(General));
    assert_eq!(
        restored.back,
        [Page::Tab(General), Page::Tab(Shortcuts), Page::Tab(Plugins)]
    );
    let enabled = WindowNavigation::capture(&history, connected(id)).restore(connected(id), true);
    assert_eq!(enabled.current, Page::Tab(Voice));
}

#[test]
fn targeted_navigation_replaces_forward_history_and_keeps_the_fifty_page_limit() {
    let id = connection();
    let mut history = History::default();
    for index in 0..61 {
        history.visit(Page::Project(index.to_string()));
    }
    assert!(history.travel(true));
    let mut current =
        WindowNavigation::capture(&history, connected(id)).restore(connected(id), false);
    current.visit(Page::Tab(Shortcuts));
    assert!(current.forward.is_empty());
    assert_eq!(current.back.len(), 50);
    assert!(current.travel(true));
    assert_eq!(current.current, Page::Project("59".into()));
}
