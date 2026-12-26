use super::*;
use serde_json::{Value, from_value, json};

fn session(id: &str, title: &str) -> Value {
    json!({"id":id,"projectId":"p","title":title,"harnessId":"h","createdAt":"now"})
}

fn workspace(id: &str, position: &str) -> Value {
    json!({"id":id,"serverId":"host","projectId":"p","name":id,"handle":id,"sidebarPosition":position,
        "isArchived":false,"createdAt":"2026-01-01T00:00:00Z"})
}

fn terminal(id: &str, position: &str, hidden: bool) -> Value {
    json!({"id":id,"providerId":"codevisor","paneType":"terminal","workspaceId":"b","position":position,
        "metadata":json!({"attachOnly":hidden}).to_string(),"title":id,"revision":1,"createdAt":"now"})
}

fn batch(cursor: u64, body: Value) -> Delta {
    let mut data = json!({"eventCursor":cursor,"projects":[],"workspaces":[],"sessions":[],"panes":[],"checkouts":[],"deleted":[]});
    data.as_object_mut()
        .unwrap()
        .extend(body.as_object().unwrap().clone());
    from_value(data).unwrap()
}

fn initial() -> Navigation {
    let mut nav = batch(
        1,
        json!({
            "workspaces":[workspace("a","aaaaaaaaaaaa1"),workspace("b","1111111111111")],
            "sessions":[session("one","first"),session("two","second")],
            "panes":[terminal("x","2",false),terminal("y","1",false),terminal("z","0",true)],
            "checkouts":[{"id":"one","path":"/a"}],
            "projects":[{"id":"p","name":"P","locations":[]}]
        }),
    )
    .changes;
    nav.normalize();
    nav
}

fn positions(nav: &Navigation) -> Vec<(&str, &str)> {
    nav.workspaces
        .iter()
        .map(|w| (w.id.as_str(), w.sidebar_position.as_deref().unwrap()))
        .collect()
}

#[test]
fn sleeping_guests_keep_their_actual_turn_through_updates_and_resume_without_a_delta() {
    let working = |id: &str| {
        let mut value = session(id, "Running");
        value["sidebarState"] = json!("inProgress");
        value
    };
    let mut nav = batch(1, json!({"sessions":[working("one"), working("two")]})).changes;
    nav.set_sandbox_suspended(true);
    let mut change = batch(2, json!({"sessions":[working("two"), working("three")]}));
    change.suspend_activity();
    nav.apply(change);
    assert_eq!(nav.sessions.len(), 3);
    for row in &nav.sessions {
        assert_eq!(row.display_state(), "idle");
        assert!(row.pane_status().is_none());
        assert_eq!(row.sidebar_state, "inProgress");
    }
    nav.set_sandbox_suspended(false);
    assert!(
        nav.sessions
            .iter()
            .all(|row| row.display_state() == "inProgress")
    );
    assert_eq!(nav.event_cursor, 2);
}

#[test]
fn session_only_updates_keep_project_pane_and_workspace_order() {
    let mut nav = initial();
    let prev = nav.clone();
    let edit = batch(3, json!({"sessions":[session("one","renamed")]}));
    assert!(edit.sessions_only());
    assert_eq!(edit.single_session_update().unwrap().id, "one");
    nav.apply(edit);
    assert_eq!(
        nav.sessions
            .iter()
            .map(|s| s.title.as_str())
            .collect::<Vec<_>>(),
        ["second", "renamed"]
    );
    let delete = batch(4, json!({"deleted":[{"table":"sessions","id":"one"}]}));
    assert!(delete.sessions_only());
    assert!(delete.single_session_update().is_none());
    nav.apply(delete);
    nav.apply(batch(2, json!({"sessions":[session("one","old")]})));
    assert_eq!(nav.event_cursor, 4);
    assert!(nav.session("one").is_none());
    assert_eq!(nav.sessions[0].id, "two");
    assert_eq!(nav.checkouts[0].id, "one");
    assert_eq!(nav.projects[0].name, "P");
    assert_eq!(positions(&nav), positions(&prev));
    assert_eq!(nav.panes, prev.panes);
}

#[test]
fn replacing_an_ordinary_terminal_with_an_attached_terminal_removes_the_previous_pane() {
    let mut nav = initial();
    let changes = batch(2, json!({"panes":[terminal("x","2",true)]}));
    assert!(!changes.sessions_only());
    nav.apply(changes);
    assert!(nav.pane("x").is_none());
    assert_eq!(nav.panes.len(), 1);
    nav.apply(batch(
        3,
        json!({"panes":[terminal("x","0",false),terminal("y","3",false)]}),
    ));
    assert_eq!(
        nav.panes.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        ["x", "y"]
    );
}

#[test]
fn mixed_events_replace_rows_after_deletions_and_match_full_normalization() {
    let mut nav = initial();
    let mut expected = initial();
    let session_a = session("one", "changed");
    let new = workspace("a", "bad");
    let late = workspace("c", "2222222222222");
    let mut updated = terminal("x", "3", false);
    updated["liveTitle"] = json!("Build complete");
    let changes = batch(
        2,
        json!({"workspaces":[new,late],"sessions":[session_a],
        "deleted":[{"table":"projects","id":"p"},{"table":"workspace_panes","id":"y"},
        {"table":"checkouts","id":"one"},{"table":"sessions","id":"one"},{"table":"sessions","id":"two"}],
        "panes":[updated,terminal("z","0",true),terminal("d","2",false)]}),
    );
    assert!(!changes.sessions_only());
    assert!(changes.single_session_update().is_none());
    nav.apply(changes);
    expected.workspaces = from_value(json!([new, workspace("b", "1111111111111"), late])).unwrap();
    expected.panes = from_value(json!([
        updated,
        terminal("d", "2", false),
        terminal("z", "0", true)
    ]))
    .unwrap();
    expected.normalize();
    assert_eq!(positions(&nav), positions(&expected));
    assert_eq!(nav.panes, expected.panes);
    assert!(nav.projects.is_empty() && nav.checkouts.is_empty());
    assert_eq!(nav.sessions.len(), 1);
    assert_eq!(nav.sessions[0].title, "changed");
}

#[test]
fn runner_snapshots_replace_all_tables_even_when_only_a_session_remains() {
    let mut nav = initial();
    let mut next = batch(2, json!({"sessions":[session("fresh","new runner")]}));
    next.complete = true;
    assert!(!next.sessions_only());
    assert!(next.single_session_update().is_none());
    nav.apply(next);
    assert!(
        nav.panes.is_empty()
            && nav.workspaces.is_empty()
            && nav.projects.is_empty()
            && nav.checkouts.is_empty()
    );
    assert_eq!(nav.sessions[0].id, "fresh");
    let mut next = batch(
        3,
        json!({"panes":[terminal("x","3",true),terminal("b","2",false),terminal("a","1",false)]}),
    );
    next.complete = true;
    nav.apply(next);
    assert_eq!(
        nav.panes.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        ["a", "b"]
    );
}

#[test]
fn workspace_archive_state_exposes_both_transitions_without_unrelated_refreshes() {
    let mut item = workspace("target", "a");
    for archived in [true, false] {
        item["isArchived"] = json!(archived);
        let edit = batch(2, json!({"workspaces":[item]}));
        assert_eq!(edit.workspace_archive_state("TARGET"), Some(archived));
        assert_eq!(edit.workspace_archive_state("other"), None);
    }
    let session = batch(3, json!({"sessions":[session("one","renamed")]}));
    assert_eq!(session.workspace_archive_state("target"), None);
}

#[test]
fn imported_projects_refresh_only_when_their_visibility_changes() {
    let mut nav = initial();
    nav.projects[0].origin = Some("imported".into());
    let rename = batch(2, json!({"sessions":[session("one","renamed")]}));
    assert!(!rename.affects_project_list(&nav));
    nav.apply(rename);
    let drop_one = batch(3, json!({"deleted":[{"table":"sessions","id":"one"}]}));
    assert!(!drop_one.affects_project_list(&nav));
    nav.apply(drop_one);
    let last = batch(4, json!({"deleted":[{"table":"sessions","id":"two"}]}));
    assert!(last.affects_project_list(&nav));
    nav.apply(last);
    let add = batch(5, json!({"sessions":[session("new","new")]}));
    assert!(add.affects_project_list(&nav));
    nav.apply(add);
    let replaced = batch(
        6,
        json!({"sessions":[session("other","newer")],"deleted":[{"table":"sessions","id":"new"}]}),
    );
    assert!(!replaced.affects_project_list(&nav));
    nav.apply(replaced);
    let mut moved = session("other", "newer");
    moved["projectId"] = json!("another");
    let change = batch(7, json!({"sessions":[moved]}));
    assert!(change.affects_project_list(&nav));
    nav.projects[0].origin = None;
    assert!(!change.affects_project_list(&nav));
}

#[test]
fn workspace_search_ignores_status_updates_and_reindexes_parentage_and_membership() {
    let nav = initial();
    let changed = |value| batch(2, value).affects_workspace_search(&nav);
    let mut update = session("one", "New title");
    update["unreadCount"] = json!(1);
    assert!(!changed(json!({"sessions":[update]})));
    assert!(!changed(json!({"checkouts":[{"id":"one","path":"/new"}]})));
    assert!(!changed(json!({"panes":[terminal("x", "3", false)]})));
    for (key, value) in [
        ("workspaceId", json!("b")),
        ("createdByAgentId", json!("two")),
        ("createdByAgentMachineId", json!("server")),
        ("forkedFromAgentId", json!("sibling")),
        ("isDetached", json!(true)),
    ] {
        let mut child = update.clone();
        child[key] = value;
        assert!(changed(json!({"sessions":[child]})), "{key}");
    }
    assert!(changed(json!({"workspaces":[workspace("a","2")]})));
    assert!(changed(
        json!({"projects":[{"id":"p","name":"Renamed","locations":[]}]})
    ));
    assert!(changed(
        json!({"deleted":[{"table":"workspaces","id":"a"}]})
    ));
    assert!(changed(
        json!({"deleted":[{"table":"sessions","id":"one"}]})
    ));
    assert!(changed(
        json!({"deleted":[{"table":"workspace_panes","id":"x"}]})
    ));
}
