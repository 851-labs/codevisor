use super::{
    AppAttribution,
    registry::{Registry, Request},
};
use crate::{
    Disclosure, History, Line,
    rows::timeline,
    tests::{assistant, page, patch},
};
use desktop_browser::{BrowserRoute, PluginDisplayMode::*};
use gpui::EntityId;
use serde_json::{Value, json};

fn resource(id: &str) -> Value {
    json!({"viewId": id, "serverId": "tools", "resourceUri": "ui://tools/card"})
}

fn summary(id: &str, sequence: u64, apps: Value) -> Value {
    let mut item = assistant(id, sequence);
    item["apps"] = apps;
    item["isGenerating"] = false.into();
    item
}

fn execution(apps: Value) -> Value {
    json!({
        "sessionUpdate": "tool_call_update",
        "toolCallId": "call",
        "title": "mcp__codevisor__execute",
        "status": "completed",
        "_meta": {"codevisorExecution": {"state": "completed", "calls": [], "apps": apps}}
    })
}

fn lines(items: Vec<Value>) -> Vec<Line> {
    let mut history = History::default();
    history.snapshot(page(items, 1, None));
    timeline(&history, &Disclosure::default())
}

#[test]
fn only_the_owning_session_can_accept_a_page_of_app_cards() {
    let mut item = summary("turn", 1, json!([resource("view")]));
    let missing = page(vec![item.clone()], 1, None);
    assert!(missing.validate_session("chat").is_err());
    item["sessionId"] = "CHAT".into();
    let saved = page(vec![item], 1, None);
    saved.validate_session("chat").unwrap();
    assert!(saved.validate_session("other").is_err());
}

#[test]
fn completed_app_appears_before_the_answer_with_work_collapsed() {
    let mut history = History::default();
    history.snapshot(page(vec![assistant("turn", 1)], 1, None));
    let turn = history.turn_mut("turn").unwrap();
    turn.live(2, &execution(json!([resource("view")]))).unwrap();
    let mut answer = patch("final", 3, "Done", 0, 4);
    answer["phase"] = "final".into();
    turn.live(3, &answer).unwrap();
    let rows = timeline(&history, &Disclosure::default());
    assert_eq!(rows.last().unwrap().message().unwrap().text(), Some("Done"));
    assert_eq!(rows[rows.len() - 2].plugin().unwrap().view_id, "view");
}

#[test]
fn summary_and_tool_apps_merge_once_in_order_with_their_own_machine() {
    let mut saved = resource(" first ");
    saved["machineId"] = " remote ".into();
    saved["serverName"] = " Charts ".into();
    let item = summary("turn", 1, json!([saved, null, {}, resource("second")]));
    let mut history = History::default();
    history.snapshot(page(vec![item], 1, None));
    let apps = json!([resource("first"), resource("third")]);
    history
        .turn_mut("turn")
        .unwrap()
        .live(2, &execution(apps))
        .unwrap();
    let rows = timeline(&history, &Disclosure::default());
    let cards: Vec<_> = rows.iter().filter_map(Line::plugin).collect();
    assert_eq!(
        cards.iter().map(|a| a.view_id.as_str()).collect::<Vec<_>>(),
        ["first", "second", "third"]
    );
    assert_eq!(cards[0].server_name, "Charts");
    assert_eq!(
        cards[0].on_machine("local").machine_id.as_deref(),
        Some("remote")
    );
    assert_eq!(cards[1].server_name, "tools");
    assert_eq!(
        cards[1].on_machine("local").machine_id.as_deref(),
        Some("local")
    );
    assert!(cards[1].tool_name.is_empty());
}

#[test]
fn malformed_resources_and_untrusted_tool_fields_never_mount() {
    let mut user = summary("user", 1, json!([resource("view")]));
    user["role"] = "user".into();
    user["text"] = execution(json!([resource("view")])).to_string().into();
    assert!(lines(vec![user]).iter().all(|line| line.plugin().is_none()));
    for (key, value) in [
        ("viewId", json!(" ")),
        ("serverId", json!("bad\nname")),
        ("machineId", json!(12)),
        ("resourceUri", json!("https://example.invalid")),
    ] {
        let mut app = resource("view");
        app[key] = value;
        let rows = lines(vec![summary("turn", 1, json!([app]))]);
        assert!(!rows.iter().any(|line| line.plugin().is_some()));
    }
    let apps = json!([resource("view")]);
    let mut failed = execution(apps.clone());
    failed["_meta"]["codevisorExecution"]["state"] = "failed".into();
    let mut raw = execution(Value::Null);
    raw["rawInput"] = json!({"apps": apps});
    raw["rawOutput"] = json!({"apps": apps});
    let mut calls = vec![failed, raw];
    for (field, value) in [
        ("title", "unrelated"),
        ("status", "in_progress"),
        ("status", "failed"),
        ("parentToolCallId", "parent"),
    ] {
        let mut tool = execution(apps.clone());
        tool[field] = value.into();
        calls.push(tool);
    }
    for tool in calls {
        let mut history = History::default();
        history.snapshot(page(vec![assistant("turn", 1)], 1, None));
        let turn = history.turn_mut("turn").unwrap();
        turn.live(2, &tool).unwrap();
        assert!(turn.plugin_apps().next().is_none(), "{tool}");
    }
}

#[test]
fn only_one_app_floats_and_reprojection_follows_the_resource_instead_of_its_row() {
    let turn = summary("turn", 2, json!([resource("a"), resource("b")]));
    let mut registry = Registry::default();
    let rows = lines(vec![turn.clone()]);
    registry.reconcile(&rows, "local");
    let mut cards = rows.iter().filter_map(Line::plugin);
    let a = cards.next().unwrap().on_machine("local");
    let b = cards.next().unwrap().on_machine("local");
    registry.show(&a, Pip).unwrap();
    let change = registry.show(&b, Pip).unwrap();
    assert_eq!(change.displaced.unwrap(), a);
    assert_eq!(registry.get(&a).unwrap().mode, Inline);
    let older = summary("older", 1, json!([resource("c")]));
    assert!(!registry.reconcile(&lines(vec![older, turn.clone()]), "local"));
    assert!(registry.pip().unwrap().row > change.row);
    assert_eq!(registry.pip().unwrap().app, b);
    registry.show(&b, Fullscreen).unwrap();
    assert!(registry.pip().is_none());
    assert!(registry.has_tab(&b));
    assert!(!registry.has_tab(&a));
    registry.show(&b, Pip).unwrap();
    assert!(!registry.has_tab(&b));
    let mut replaced = turn;
    replaced["apps"][1]["machineId"] = "other".into();
    assert!(registry.reconcile(&lines(vec![replaced]), "local"));
    assert!(registry.get(&b).is_none());
    assert!(registry.show(&b, Pip).is_none());
}

#[test]
fn a_fork_keeps_the_source_card_read_only() {
    let original = summary("original", 1, json!([resource("original")]));
    let mut fork = assistant("fork", 2);
    fork["origin"] = "fork".into();
    fork["role"] = "user".into();
    let next = summary("next", 3, json!([resource("next")]));
    let rows = lines(vec![original, fork, next]);
    let mut registry = Registry::default();
    registry.reconcile(&rows, "local");
    let mut cards = rows.iter().filter_map(Line::plugin);
    assert!(
        registry
            .get(&cards.next().unwrap().on_machine("local"))
            .is_none()
    );
    assert!(
        registry
            .get(&cards.next().unwrap().on_machine("local"))
            .is_some()
    );
}

#[test]
fn only_the_current_visible_browser_can_send_or_expand_its_own_app() {
    let rows = lines(vec![summary("turn", 1, json!([resource("view")]))]);
    let mut registry = Registry::default();
    registry.reconcile(&rows, "local");
    let app = rows
        .iter()
        .find_map(Line::plugin)
        .unwrap()
        .on_machine("local");
    let entry = registry.get(&app).unwrap();
    let source = EntityId::from(1);
    let current = Some(source);
    let message = |id: &str| BrowserRoute::PluginMessage {
        view_id: id.into(),
        text: "go".into(),
    };
    let display = |mode| BrowserRoute::PluginDisplay {
        view_id: "view".into(),
        mode,
    };
    let send = message("view");
    assert!(matches!(
        entry.request(source, current, true, &send),
        Some(Request::Message("go"))
    ));
    assert!(
        entry
            .request(source, current, true, &message("other"))
            .is_none()
    );
    assert!(
        entry
            .request(source, current, true, &BrowserRoute::Close)
            .is_none()
    );
    assert!(
        entry
            .request(source, Some(EntityId::from(2)), true, &send)
            .is_none()
    );
    assert!(entry.request(source, current, false, &send).is_none());
    assert!(
        entry
            .request(source, current, false, &display(Pip))
            .is_none()
    );
    assert!(matches!(
        entry.request(source, current, true, &display(Pip)),
        Some(Request::Display(Pip))
    ));
    registry.show(&app, Pip).unwrap();
    let floating = registry.get(&app).unwrap();
    assert!(
        floating
            .request(source, current, false, &display(Inline))
            .is_none()
    );
    assert!(
        floating
            .request(source, current, true, &display(Inline))
            .is_some()
    );
    registry.show(&app, Fullscreen).unwrap();
    assert!(
        registry
            .get(&app)
            .unwrap()
            .request(source, current, true, &send)
            .is_none()
    );
}

#[test]
fn a_refresh_can_restore_app_attribution_without_a_new_message_revision() {
    let mut item = assistant("user", 1);
    item["role"] = "user".into();
    item["text"] = "via Charts".into();
    item["isGenerating"] = false.into();
    let mut history = History::default();
    history.snapshot(page(vec![item.clone()], 1, None));
    assert!(history.turns[0].item.attribution.is_none());
    item["attribution"] = json!({"kind": "app", "viewId": "view", "plugin": " Charts "});
    history.snapshot(page(vec![item], 2, None));
    assert_eq!(
        history.turns[0]
            .item
            .attribution
            .as_ref()
            .map(AppAttribution::sender),
        Some("Charts")
    );
}

#[test]
fn a_plugin_card_tracks_its_pane_across_reprojection_and_drops_it_on_return() {
    use super::{PluginPlacement, PluginTab};
    let local = desktop_core::Client::new("http://127.0.0.1:2222", None).unwrap();
    let source = summary("turn", 4, json!([resource("a")]));
    let rows = lines(vec![source.clone()]);
    let app = rows
        .iter()
        .find_map(Line::plugin)
        .unwrap()
        .on_machine("local");
    let mut registry = Registry::default();
    registry.reconcile(&rows, "local");
    let mut tab = PluginTab {
        resource: (*app).clone(),
        connection: local.connection_id(),
        pane: "app-pane".into(),
        placement: PluginPlacement::Split,
    };
    assert!(registry.bind(&tab).is_none());
    let opened = registry.show(&app, Fullscreen).unwrap();
    assert!(registry.get(&app).unwrap().tab.is_none());
    assert_eq!(registry.bind(&tab), Some(opened.row));
    assert!(registry.bind(&tab).is_none());
    registry.reconcile(&lines(vec![assistant("older", 2), source]), "local");
    assert!(registry.get(&app).unwrap().row > opened.row);
    assert!(registry.get(&app).unwrap().tab.as_ref() == Some(&tab));
    tab.placement = PluginPlacement::Tab;
    assert!(registry.bind(&tab).is_some());
    let mut other = tab.clone();
    other.resource.machine_id = Some("other".into());
    assert!(registry.bind(&other).is_none());
    assert!(registry.get(&app).unwrap().tab.as_ref() == Some(&tab));
    registry.show(&app, Inline).unwrap();
    assert!(registry.get(&app).unwrap().tab.is_none());
    assert!(registry.bind(&tab).is_none());
}

#[test]
fn adjacent_plugin_cards_share_a_group_gap_and_leave_room_before_text() {
    let mut item = summary("turn", 1, json!([resource("a"), resource("b")]));
    item["text"] = "The results are ready.".into();
    let rows = lines(vec![item]);
    let cards = rows
        .iter()
        .position(|line| line.plugin().is_some())
        .unwrap();
    assert!(rows[cards + 1].plugin().is_some());
    assert_eq!(rows[cards + 1].message().unwrap().gap, 12.);
    assert_eq!(rows[cards + 2].message().unwrap().gap, 14.);
}
