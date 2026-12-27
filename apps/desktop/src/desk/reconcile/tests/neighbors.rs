use super::*;
use crate::layout::Direction;

fn navigation(order: &[&str]) -> Navigation {
    let mut nav = workspace("code", false);
    nav.panes.clear();
    for &id in order {
        let agent = id.starts_with("agent");
        let chat = agent || id == "main";
        if agent {
            nav.sessions.push(
                from_value(json!({
                    "id":id.to_ascii_uppercase(), "projectId":"project", "serverId":"host",
                    "workspaceId":"CODE", "createdByAgentId":"owner", "harnessId":"test",
                    "title":id, "createdAt":"now"
                }))
                .unwrap(),
            );
        }
        nav.panes.push(
            from_value(json!({
                "id":id, "workspaceId":"code", "providerId":"codevisor",
                "paneType":if chat { "chat" } else { "file" }, "title":id,
                "resourceKind":chat.then_some("session"), "resourceId":id,
                "revision":1, "createdAt":"now"
            }))
            .unwrap(),
        );
    }
    nav
}

fn opened(nav: &Navigation, selected: &str) -> BTreeMap<String, Layout> {
    let mut layouts = BTreeMap::new();
    reconcile_layouts(nav, &mut layouts);
    layouts.get_mut("code").unwrap().select(selected);
    assert_eq!(layouts["code"].focus, selected);
    layouts
}

fn close(nav: &mut Navigation, layouts: &mut BTreeMap<String, Layout>, ids: &[&str]) {
    nav.panes.retain(|pane| !ids.contains(&pane.id.as_str()));
    reconcile_layouts(nav, layouts);
}

#[test]
fn a_tab_inserted_by_the_same_refresh_is_not_a_neighbor_of_the_closed_tab() {
    let mut layouts = opened(
        &navigation(&["main", "left", "agent", "file", "right"]),
        "file",
    );
    let refreshed = navigation(&["main", "left", "agent", "new", "right"]);
    reconcile_layouts(&refreshed, &mut layouts);
    assert_eq!(layouts["code"].focus, "left");
}

#[test]
fn closing_a_file_prefers_the_nearest_visible_left_tab_over_a_closer_right_tab() {
    let mut nav = navigation(&["main", "left", "agent1", "agent2", "file", "right"]);
    let mut layouts = opened(&nav, "file");
    close(&mut nav, &mut layouts, &["file"]);
    let layout = &layouts["code"];
    assert_eq!(layout.focus, "left");
    assert!(layout.tab("agent1").is_some());
    assert!(layout.tab("agent2").is_some());
}

#[test]
fn a_background_close_keeps_the_open_agent_and_closing_it_skips_hidden_siblings() {
    let mut nav = navigation(&["main", "agent1", "agent2", "file"]);
    let mut layouts = opened(&nav, "agent2");
    close(&mut nav, &mut layouts, &["file"]);
    assert_eq!(layouts["code"].focus, "agent2");
    close(&mut nav, &mut layouts, &["agent2"]);
    assert_eq!(layouts["code"].focus, "main");
}

#[test]
fn a_batch_with_no_visible_left_survivor_skips_hidden_tabs_on_both_sides() {
    let mut nav = navigation(&[
        "main", "agent1", "left", "file", "gone", "agent2", "right", "last",
    ]);
    let mut layouts = opened(&nav, "file");
    close(&mut nav, &mut layouts, &["main", "left", "file", "gone"]);
    assert_eq!(layouts["code"].focus, "right");
}

#[test]
fn a_reordered_main_stays_first_and_only_entirely_agent_owned_splits_are_hidden() {
    let mut nav = navigation(&["main", "left", "agent1", "agent2", "agent3", "file"]);
    let mut layouts = opened(&nav, "file");
    let layout = layouts.get_mut("code").unwrap();
    layout.group("agent1", "left", Direction::Right);
    layout.group("agent3", "agent2", Direction::Down);
    layout
        .reorder(
            ["left", "main", "agent2", "file"]
                .map(String::from)
                .to_vec(),
        )
        .unwrap();
    layout.select("file");

    close(&mut nav, &mut layouts, &["file"]);
    let layout = &layouts["code"];
    assert_eq!(layout.focus, "agent1");
    assert!(layout.active().unwrap().contains("left"));
}

#[test]
fn only_an_attached_agent_in_this_workspace_on_this_machine_is_skipped() {
    for (workspace, server, resource, detached, expected) in [
        (None, None, None, false, "main"),
        (Some("other"), None, None, false, "agent"),
        (None, Some("guest"), None, false, "agent"),
        (None, None, Some("guest"), false, "agent"),
        (None, None, None, true, "agent"),
    ] {
        let mut nav = navigation(&["main", "agent", "file"]);
        let session = &mut nav.sessions[0];
        session.workspace_id = workspace.map(String::from);
        session.server_id = server.map(String::from);
        session.is_detached = detached;
        nav.panes[1].resource_server_id = resource.map(String::from);
        let mut layouts = opened(&nav, "file");
        close(&mut nav, &mut layouts, &["file"]);
        assert_eq!(layouts["code"].focus, expected);
    }
}
