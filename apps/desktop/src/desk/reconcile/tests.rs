use super::*;
use serde_json::{from_value, json};

mod empty;
mod neighbors;

fn reconcile_layouts(nav: &Navigation, layouts: &mut BTreeMap<String, Layout>) {
    super::reconcile_layouts(nav, layouts, Some("host"), |_| None, |_, _, _| {});
}

fn workspace(id: &str, bot: bool) -> Navigation {
    let mut nav = Navigation::default();
    nav.projects.push(
        from_value(json!({"id":"PROJECT","name":"Project","isBot":bot,"locations":[]})).unwrap(),
    );
    nav.workspaces.push(
        from_value(json!({
            "id":id,"name":"Home","handle":"chat","projectId":"project","serverId":"host",
            "isArchived":false,"createdAt":"now","mainSessionId":"main"
        }))
        .unwrap(),
    );
    for (pane, server, chat) in [
        ("guest", "other", "main"),
        ("side", "host", "second"),
        ("primary", "host", "main"),
    ] {
        nav.panes.push(from_value(json!({"id":pane,"workspaceId":id,"paneType":"chat","providerId":"codevisor",
            "title":"Chat","createdAt":"now","revision":1,"resourceKind":"session","resourceId":chat,"resourceServerId":server})).unwrap());
    }
    nav
}

#[test]
fn ordinary_tabs_stay_main_first_and_keep_a_non_primary_selection() {
    let mut nav = workspace("code", false);
    let mut layouts = BTreeMap::new();
    reconcile_layouts(&nav, &mut layouts);
    let layout = layouts.get_mut("code").unwrap();
    assert_eq!(layout.tabs.len(), 3);
    assert_eq!(layout.tabs[0].first(), "primary");
    layout.select("side");
    let previous = layout.clone();
    reconcile_layouts(&nav, &mut layouts);
    assert_eq!(layouts["code"], previous);
    nav.panes.clear();
    reconcile_layouts(&nav, &mut layouts);
    assert!(layouts.is_empty());
}

#[test]
fn bot_projects_fold_splits_with_the_local_conversation_first() {
    let nav = workspace("bot", true);
    let mut layouts = BTreeMap::new();
    reconcile_layouts(&nav, &mut layouts);
    let layout = &layouts["bot"];
    assert_eq!(layout.tabs.len(), 1);
    let mut leaves = Vec::new();
    layout.tabs[0].leaves(&mut leaves);
    assert_eq!(leaves, ["primary", "guest", "side"]);
}

const CHAT: &str = "a80c464b-02e7-4bd9-8afe-d4c5fc8937a2";
const SHELL: &str = "15ed81bb-c926-4114-8d36-4d8e2c28bc54:9e0a823b-e1ce-48de-b7fa-72f77a641498";

fn grouped(kind: &str) -> (Navigation, BTreeMap<String, Layout>) {
    let mut nav = workspace("code", false);
    let side = &mut nav.panes[1];
    if kind == "terminal" {
        side.pane_type = "terminal".into();
        side.resource_kind = Some("terminal".into());
        side.resource_id = Some(SHELL.into());
    } else {
        side.resource_id = Some(CHAT.into());
    }
    side.resource_server_id = None;
    side.checkout_id = Some("same".into());
    let mut layouts = BTreeMap::new();
    reconcile_layouts(&nav, &mut layouts);
    let layout = layouts.get_mut("code").unwrap();
    layout.group("guest", "side", crate::layout::Direction::Right);
    layout
        .tabs
        .iter_mut()
        .find(|t| t.contains("side"))
        .unwrap()
        .resize("side", "guest", 0.38);
    layout.select("side");
    (nav, layouts)
}

#[test]
fn new_id_for_the_same_local_chat_keeps_the_split_tab_focus_and_fraction() {
    let (mut nav, mut layouts) = grouped("chat");
    let original = &layouts["code"];
    let tab = original.tab_id(original.active().unwrap()).to_string();
    nav.panes[1].id = "new".into();
    nav.panes[1].resource_id = Some(CHAT.to_ascii_uppercase());
    nav.panes[1].resource_server_id = Some("host".into());
    reconcile_layouts(&nav, &mut layouts);
    let layout = &layouts["code"];
    assert_eq!(layout.focus, "new");
    let tree = layout.active().unwrap();
    assert!(tree.contains("guest"));
    assert!(!tree.contains("side"));
    assert_eq!(layout.tab_id(tree), tab);
    assert_eq!(tree.splits()[0].fractions[0], 0.38_f32 as f64);
    let saved = layout.clone();
    reconcile_layouts(&nav, &mut layouts);
    assert_eq!(layouts["code"], saved);
}

#[test]
fn replaced_terminal_restores_an_inactive_split_and_floating_frame_after_restart() {
    let (mut nav, mut layouts) = grouped("terminal");
    let layout = layouts.get_mut("code").unwrap();
    assert!(layout.float("side"));
    let frame = crate::layout::floating::Frame {
        x: 10.,
        y: 20.,
        width: 410.,
        height: 290.,
    };
    layout.place("side", frame);
    layout.select("primary");
    let mut restored = serde_json::from_slice(&serde_json::to_vec(&layouts).unwrap()).unwrap();
    nav.panes[1].id = "updated".into();
    nav.panes[1].resource_server_id = Some("host".into());
    reconcile_layouts(&nav, &mut restored);
    let layout = restored.get_mut("code").unwrap();
    assert_eq!(layout.focus, "primary");
    let tree = layout
        .tabs
        .iter()
        .find(|tab| tab.contains("updated"))
        .unwrap();
    assert!(tree.contains("guest"));
    assert_eq!(layout.tab_focus(tree), "updated");
    layout.select("updated");
    assert_eq!(layout.cards().next().unwrap().frame, Some(frame));
}

#[test]
fn replacement_requires_the_same_workspace_checkout_kind_and_machine() {
    for change in 0..9 {
        let (mut nav, mut layouts) = grouped("chat");
        let pane = &mut nav.panes[1];
        pane.id = "different".into();
        match change {
            0 => pane.resource_server_id = Some("other".into()),
            1 => pane.checkout_id = Some("different".into()),
            2 => pane.provider_id = "plugin-app".into(),
            3 => pane.resource_kind = Some("terminal".into()),
            4 => nav.workspaces[0].is_archived = true,
            5 => nav.workspaces[0].project_id = "reassigned".into(),
            6 => nav.workspaces[0].created_at = "later".into(),
            7 => nav.workspaces[0].server_id = "peer".into(),
            _ => pane.resource_id = Some("10a51609-ff66-49f5-8936-fa73d257b37a".into()),
        }
        reconcile_layouts(&nav, &mut layouts);
        let layout = &layouts["code"];
        assert_ne!(layout.focus, "different", "change {change}");
        assert!(!layout.active().unwrap().contains("different"));
    }
}

#[test]
fn ambiguous_chat_replacements_and_existing_pane_ids_never_claim_a_split() {
    for order in 0..3 {
        let (mut nav, mut layouts) = grouped("chat");
        let mut similar = nav.panes[1].clone();
        similar.id = "other".into();
        if order != 2 {
            nav.panes.push(similar);
        }
        if order == 1 {
            reconcile_layouts(&nav, &mut layouts);
            nav.panes.pop();
        }
        if order == 2 {
            nav.panes[2].resource_id = Some(CHAT.into());
            nav.panes.remove(1);
        } else {
            nav.panes[1].id = "new".into();
        }
        reconcile_layouts(&nav, &mut layouts);
        assert_eq!(layouts["code"].focus, "guest");
        assert!(layouts["code"].active().unwrap().splits().is_empty());
    }
}

fn connection() -> ConnectionId {
    desktop_core::Client::new("http://127.0.0.1:1234", None)
        .unwrap()
        .connection_id()
}

#[test]
fn guest_replacements_require_a_continuous_live_connection() {
    let original = connection();
    for outcome in 0..6 {
        let (mut nav, mut layouts) = grouped("chat");
        nav.panes[1].resource_server_id = Some("guest-host".into());
        let sync = |nav: &Navigation,
                    layouts: &mut BTreeMap<String, Layout>,
                    live: Option<ConnectionId>| {
            super::reconcile_layouts(
                nav,
                layouts,
                Some("host"),
                |server| (server == "guest-host").then_some(live).flatten(),
                |_, _, _| {},
            )
        };
        sync(&nav, &mut layouts, Some(original));
        if outcome == 5 {
            sync(&nav, &mut layouts, None);
        }
        let bytes = serde_json::to_string(&layouts).unwrap();
        assert!(!bytes.contains(CHAT));
        if outcome == 3 {
            layouts = serde_json::from_str(&bytes).unwrap();
        }
        let current = match outcome {
            1 => None,
            2 => Some(connection()),
            _ => Some(original),
        };
        nav.panes[1].id = "rebound".into();
        if outcome == 4 {
            nav.panes[1].resource_server_id = None;
        }
        assert_eq!(sync(&nav, &mut layouts, current), outcome == 0);
        let layout = &layouts["code"];
        assert_eq!(layout.focus == "rebound", outcome == 0);
        assert_eq!(layout.tabs.len() == 2, outcome == 0);
    }
}

#[test]
fn a_reused_pane_id_anywhere_in_the_snapshot_prevents_transfer() {
    let (mut nav, mut layouts) = grouped("chat");
    let mut moved = nav.panes[1].clone();
    moved.workspace_id = "different".into();
    nav.panes.push(moved);
    nav.panes[1].id = "fresh".into();
    reconcile_layouts(&nav, &mut layouts);
    assert_eq!(layouts["code"].focus, "guest");
}

#[test]
fn missing_or_unverified_identity_and_old_profiles_never_guess_the_binding() {
    for change in 0..4 {
        let (mut nav, mut layouts) = grouped("chat");
        if change == 0 {
            let mut data = serde_json::to_value(&layouts).unwrap();
            data["code"].as_object_mut().unwrap().remove("bindings");
            layouts = serde_json::from_value(data).unwrap();
        } else if change == 1 {
            super::reconcile_layouts(&nav, &mut layouts, None, |_| None, |_, _, _| {});
        } else if change == 2 {
            nav.panes[1].resource_id = None;
            reconcile_layouts(&nav, &mut layouts);
            nav.panes[1].resource_id = Some(CHAT.into());
        } else {
            nav.panes[1].provider_id = "extension".into();
            reconcile_layouts(&nav, &mut layouts);
            nav.panes[1].provider_id = "codevisor".into();
        }
        nav.panes[1].id = "fresh".into();
        reconcile_layouts(&nav, &mut layouts);
        assert_eq!(layouts["code"].focus, "guest");
    }
}

#[test]
fn replacement_of_both_members_keeps_the_original_tab_and_reports_each_new_id_once() {
    let (mut nav, mut layouts) = grouped("chat");
    nav.panes[0].resource_server_id = None;
    nav.panes[0].pane_type = "terminal".into();
    nav.panes[0].resource_kind = Some("terminal".into());
    nav.panes[0].resource_id = Some(SHELL.into());
    reconcile_layouts(&nav, &mut layouts);
    let layout = layouts.get_mut("code").unwrap();
    layout
        .reorder(vec!["side".into(), "primary".into()])
        .unwrap();
    nav.panes[0].id = "shell".into();
    nav.panes[1].id = "chat".into();
    let mut report = Vec::new();
    assert!(super::reconcile_layouts(
        &nav,
        &mut layouts,
        Some("host"),
        |_| None,
        |ws, before, after| {
            assert_eq!(ws, "code");
            report.push((before.to_string(), after.to_string()));
        }
    ));
    report.sort();
    assert_eq!(
        report,
        vec![
            ("guest".into(), "shell".into()),
            ("side".into(), "chat".into())
        ]
    );
    let layout = &layouts["code"];
    assert_eq!(layout.focus, "chat");
    assert_eq!(layout.tab_id(&layout.tabs[0]), "side");
    assert!(layout.tabs[0].contains("shell"));
}

#[test]
fn terminal_attachment_keys_match_exactly_even_when_they_contain_uuids() {
    let (mut nav, mut layouts) = grouped("terminal");
    nav.panes[1].id = "new".into();
    nav.panes[1].resource_id = Some(SHELL.to_ascii_uppercase());
    reconcile_layouts(&nav, &mut layouts);
    assert_eq!(layouts["code"].focus, "guest");
}

#[test]
fn named_terminal_keys_are_only_matched_within_the_current_connection() {
    for key in ["user-key", "shell:/my folder"] {
        let (mut nav, mut layouts) = grouped("terminal");
        nav.panes[1].resource_id = Some(key.to_owned());
        reconcile_layouts(&nav, &mut layouts);
        let encoded = serde_json::to_string(&layouts).unwrap();
        assert!(!encoded.contains(key));
        assert!(!format!("{layouts:?}").contains(key));
        let mut restored = serde_json::from_str(&encoded).unwrap();
        nav.panes[1].id = "replacement".into();
        reconcile_layouts(&nav, &mut layouts);
        reconcile_layouts(&nav, &mut restored);
        assert_eq!(layouts["code"].focus, "replacement");
        assert_eq!(restored["code"].focus, "guest");
    }
}
