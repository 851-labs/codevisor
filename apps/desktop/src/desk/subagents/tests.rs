use super::*;
use desktop_core::navigation::Navigation;
use serde_json::json;

fn parent() -> Pane {
    serde_json::from_value(json!({
        "id":"parent","providerId":"codevisor","paneType":"chat","workspaceId":"w",
        "title":"Parent","resourceKind":"session","resourceId":"s","resourceServerId":"peer","revision":1,"createdAt":""
    })).unwrap()
}
fn request(tool: &str, new_tab: bool) -> OpenSubagent {
    OpenSubagent {
        tool_call_id: tool.into(),
        task_id: Some(format!("task-{tool}")),
        title: format!("Agent {tool}"),
        new_tab,
    }
}
#[test]
fn opening_nested_agents_reuses_the_split_but_new_tabs_stay_separate() {
    let mut layout = Layout::default();
    let mut tabs = vec![];
    let parent = parent();
    layout.reconcile([parent.id.as_str()]);
    let first = placement(
        &mut layout,
        &mut tabs,
        &parent,
        &request("one", false),
        true,
    )
    .unwrap();
    assert_eq!(layout.tabs.len(), 1);
    assert_eq!(layout.focus, first);
    assert!(layout.active().unwrap().contains(&parent.id));
    let mut update = request("one", false);
    update.tool_call_id = "followup".into();
    assert_eq!(
        placement(&mut layout, &mut tabs, &parent, &update, false).unwrap(),
        first
    );
    assert_eq!(tabs[0].subagent.as_ref().unwrap().tool_call_id, "one");
    let second = placement(
        &mut layout,
        &mut tabs,
        &parent,
        &request("two", false),
        false,
    )
    .unwrap();
    assert_eq!(first, second);
    assert_eq!(tabs[0].subagent.as_ref().unwrap().tool_call_id, "two");
    let third = placement(
        &mut layout,
        &mut tabs,
        &parent,
        &request("three", true),
        true,
    )
    .unwrap();
    assert_ne!(second, third);
    assert_eq!(layout.tabs.len(), 2);
    assert_eq!(layout.focus, third);
    assert_eq!(
        placement(&mut layout, &mut tabs, &parent, &request("two", true), true).unwrap(),
        second
    );
    assert_eq!(tabs.len(), 2);
    assert_eq!(layout.focus, second);
}

#[test]
fn restored_viewer_is_local_and_cannot_switch_to_a_different_machine_or_survive_its_parent() {
    let mut nav: Navigation = serde_json::from_value(json!({
        "eventCursor":1,"sessions":[],"projects":[],"panes":[],"checkouts":[],
        "workspaces":[{"id":"w","name":"Project","serverId":"host","handle":"one","projectId":"p","isArchived":false,"createdAt":""}]
    })).unwrap();
    nav.panes.push(parent());
    let mut layout = Layout::default();
    layout.reconcile(["parent"]);
    let mut tabs = vec![];
    let id = placement(
        &mut layout,
        &mut tabs,
        &parent(),
        &request("task", false),
        false,
    )
    .unwrap();
    assert_eq!(layout.tabs.len(), 2);
    assert!(layout.active().unwrap().contains(&id));
    let mut restored: Vec<LocalTab> =
        serde_json::from_value(serde_json::to_value(tabs).unwrap()).unwrap();
    LocalTab::project(&mut restored, &mut nav);
    LocalTab::project(&mut restored, &mut nav);
    let viewer = nav.pane(&id).unwrap();
    assert!(LocalTab::is_subagent(viewer));
    assert!(!LocalTab::is_blank(viewer));
    assert!(viewer.session_id().is_none());
    assert_eq!(nav.panes.len(), 2);
    let mut without = nav.clone();
    without.panes.retain(|p| p.id != "parent");
    LocalTab::project(&mut restored.clone(), &mut without);
    assert!(without.panes.is_empty());
    nav.panes[0].resource_server_id = None;
    LocalTab::project(&mut restored, &mut nav);
    assert!(restored.is_empty());
    assert_eq!(nav.panes.len(), 1);
}

#[test]
fn document_actions_require_the_original_parent_pane_and_workspace() {
    let mut nav: Navigation = serde_json::from_value(json!({
        "eventCursor":1,"sessions":[],"projects":[],"panes":[],"checkouts":[],
        "workspaces":[{"id":"w","name":"Project","serverId":"host","handle":"one","projectId":"p","isArchived":false,"createdAt":""}]
    })).unwrap();
    nav.panes.push(parent());
    let mut layout = Layout::default();
    layout.reconcile(["parent"]);
    let mut tabs = Vec::new();
    let id = placement(
        &mut layout,
        &mut tabs,
        &parent(),
        &request("child", false),
        true,
    )
    .unwrap();
    LocalTab::project(&mut tabs, &mut nav);
    let agent = tabs[0].subagent.clone().unwrap();
    let parent_id = |workspace: &str, descriptor: &Subagent, nav: &Navigation| {
        viewer_parent(nav, &tabs, workspace, &id, descriptor).map(|p| p.id.clone())
    };
    assert_eq!(parent_id("w", &agent, &nav).as_deref(), Some("parent"));
    assert!(parent_id("other", &agent, &nav).is_none());
    let mut rebound = agent.clone();
    rebound.parent = "replacement".into();
    assert!(parent_id("w", &rebound, &nav).is_none());
    let mut duplicate = parent();
    duplicate.id = "second".into();
    nav.panes.push(duplicate);
    assert!(parent_id("w", &agent, &nav).is_none());
    nav.panes.pop();
    nav.panes[0].resource_server_id = None;
    assert!(parent_id("w", &agent, &nav).is_none());
}

#[test]
fn view_actions_ignore_replacement_connections_wrong_owners_and_archived_sessions() {
    let client = desktop_core::Client::new("http://127.0.0.1:3102", None).unwrap();
    let replacement = desktop_core::Client::new("http://127.0.0.1:3102", None).unwrap();
    let session: desktop_core::navigation::Session = serde_json::from_value(json!({
        "id":"s","projectId":"p","title":"Parent","harnessId":"test","createdAt":"",
        "workspaceId":"remote-workspace","serverId":"peer"
    }))
    .unwrap();
    let valid =
        |host: &str, current: &desktop_core::Client, s: &desktop_core::navigation::Session| {
            valid_owner(
                &parent(),
                host,
                s,
                client.connection_id(),
                current.connection_id(),
            )
        };
    assert!(valid("host", &client, &session));
    assert!(!valid("host", &replacement, &session));
    assert!(!valid("peer", &client, &session));
    let mut changed = session.clone();
    changed.server_id = Some("other".into());
    assert!(!valid("host", &client, &changed));
    changed = session.clone();
    changed.is_archived = true;
    assert!(!valid("host", &client, &changed));
    changed = session;
    changed.id = "other".into();
    assert!(!valid("host", &client, &changed));
}
