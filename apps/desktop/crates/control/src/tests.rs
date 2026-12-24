use crate::*;
use serde_json::{Value, json};

fn command(packet: Value) -> Result<Command, &'static str> {
    let mut packet = packet;
    packet["requestId"] = json!("call");
    let incoming = wire::decode(&serde_json::to_vec(&packet).unwrap()).unwrap();
    assert_eq!(incoming.request_id, "call");
    incoming.command
}

#[test]
fn a_window_without_a_host_sends_only_its_name_and_actual_platform() {
    let bytes = wire::hello("Codevisor Desktop (ABCDEF01)", None).unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&bytes).unwrap(),
        json!({
            "type": "hello",
            "name": "Codevisor Desktop (ABCDEF01)",
            "platform": std::env::consts::OS
        })
    );
}

#[test]
fn navigation_requires_native_ids_and_preserves_the_destination_kind() {
    let id = "3E6C0A52-5B1F-4D4E-9A0C-2F7D8E1B4C11";
    for (kind, expected) in [
        ("chat", DestinationKind::Chat),
        ("pane", DestinationKind::Pane),
        ("tab", DestinationKind::Tab),
        ("leaf", DestinationKind::Leaf),
    ] {
        let navigation = json!({"workspaceId":id,"destination":{"id":id,"kind":kind}});
        assert_eq!(
            command(json!({"method":"navigate","navigation":navigation})),
            Ok(Command::Navigate(NavigationRequest {
                workspace_id: id.to_lowercase(),
                destination: Some(Destination {
                    kind: expected,
                    id: id.to_lowercase()
                })
            }))
        );
    }
    for bad in [
        json!({"workspaceId":"notes-pane"}),
        json!({"workspaceId":id.replace('-', "")}),
        json!({"workspaceId":id,"destination":{"kind":"chat","id":"other"}}),
        json!({"workspaceId":id,"destination":{"kind":"url","id":id}}),
    ] {
        assert_eq!(
            command(json!({"method":"navigate","navigation":bad})),
            Err("Invalid navigate request")
        );
    }
}

#[test]
fn layout_preserves_selection_by_default_and_carries_stale_split_guard() {
    let mut layout = json!({"workspaceId":"ws","action":{"kind":"resize","branchPath":[1,0],"tabId":"tab","fractions":[0.4,0.6],"expectedChildren":[["a","b"],["c"]]}});
    let decode = |payload: &Value| command(json!({"method":"layout","layout":payload}));
    assert_eq!(
        decode(&layout),
        Ok(Command::Layout(LayoutRequest {
            workspace_id: "ws".into(),
            focus: false,
            action: LayoutAction::Resize {
                tab_id: "tab".into(),
                branch_path: vec![1, 0],
                fractions: vec![0.4, 0.6],
                expected_children: vec![vec!["a".into(), "b".into()], vec!["c".into()]]
            }
        }))
    );
    for fractions in [
        json!([0, 1]),
        json!([1.1, -0.1]),
        json!([0.5, 0.7]),
        json!([1]),
    ] {
        layout["action"]["fractions"] = fractions;
        assert!(decode(&layout).is_err());
    }
    layout["focus"] = json!(true);
    layout["action"] =
        json!({"kind":"move","leafId":"left","targetLeafId":"right","edge":"bottom"});
    assert_eq!(
        decode(&layout),
        Ok(Command::Layout(LayoutRequest {
            workspace_id: "ws".into(),
            focus: true,
            action: LayoutAction::Move {
                leaf_id: "left".into(),
                target_leaf_id: "right".into(),
                edge: Edge::Bottom
            }
        }))
    );
    layout["focus"] = json!("false");
    assert_eq!(decode(&layout), Err("Invalid layout request"));
}

#[test]
fn only_supported_ui_payloads_can_reach_the_window() {
    assert_eq!(
        command(json!({"method":"page","page":{"page":"new_chat","projectId":"project"}})),
        Ok(Command::Page(PageRequest::NewChat {
            project_id: Some("project".into())
        }))
    );
    assert_eq!(
        command(
            json!({"method":"window","window":{"action":"frame","x":-10,"y":0,"width":640,"height":480}})
        ),
        Ok(Command::Window(WindowRequest::Frame {
            x: -10.,
            y: 0.,
            width: 640.,
            height: 480.
        }))
    );
    assert_eq!(
        command(json!({"method":"window","window":{"action":"focus"}})),
        Ok(Command::Window(WindowRequest::Focus))
    );
    for bad in [
        json!({"method":"exec","command":"run"}),
        json!({"method":"window","window":{"action":"focus","command":"run"}}),
        json!({"method":"layout","layout":["ws",{"kind":"new_tab"},true]}),
        json!({"method":"context","window":{"action":"focus"}}),
        json!({"method":"window","window":{"action":"exec"}}),
        json!({"method":"window","window":{"action":"fullscreen"}}),
        json!({"method":"window","window":{"action":"frame","x":0,"y":0,"width":0,"height":480}}),
        json!({"method":"page","page":{"page":"terminal"}}),
        json!({"method":"layout","layout":{"workspaceId":"ws","action":{"kind":"split","edge":"down","leafId":"leaf"}}}),
    ] {
        assert!(command(bad.clone()).is_err(), "{bad}");
    }
    assert_eq!(
        command(json!({"method":"navigate"})),
        Err("Missing navigation request")
    );
    assert!(wire::decode(br#"{"method":"context"}"#).is_err());
    assert!(wire::decode(br#"{"method":"context","requestId":"a","requestId":"b"}"#).is_err());
}

#[test]
fn broker_receives_structured_context_and_no_null_optionals() {
    let mut context = ClientContext {
        is_active: true,
        workspace_id: Some("ws".into()),
        workspaces: vec![WorkspaceContext {
            id: "ws".into(),
            project_id: "project".into(),
            name: "Workspace".into(),
            tab_id: "tab".into(),
            tabs: vec![TabContext {
                id: "tab".into(),
                panes: vec![PaneContext {
                    id: "p".into(),
                    kind: "chat".into(),
                    title: "Chat".into(),
                    session_id: Some("s".into()),
                    leaf_id: None,
                }],
                active_leaf_id: None,
                splits: Some(vec![SplitContext {
                    branch_path: vec![],
                    orientation: "horizontal".into(),
                    fractions: vec![0.5, 0.5],
                    children: vec![vec!["a".into()], vec!["b".into()]],
                }]),
            }],
            layout_actions: Some(vec![]),
            ..Default::default()
        }],
        page: Some(PageContext {
            page: "workspace".into(),
            settings_section: Some("general".into()),
            presentation: Some("settings".into()),
        }),
        capabilities: Some(Capabilities {
            pages: vec!["settings".into()],
            ..Default::default()
        }),
        ..Default::default()
    };
    let reply = |ctx: &ClientContext| {
        serde_json::from_slice::<Value>(&wire::response("q", Ok(ctx)).unwrap()).unwrap()
    };
    assert_eq!(
        reply(&context),
        json!({
            "type":"response","requestId":"q","context":{"isActive":true,"workspaceId":"ws",
            "workspaces":[{"id":"ws","projectId":"project","name":"Workspace","tabId":"tab","layoutActions":[],
            "tabs":[{"id":"tab","panes":[{"id":"p","kind":"chat","title":"Chat","sessionId":"s"}],
            "splits":[{"branchPath":[],"orientation":"horizontal","fractions":[0.5,0.5],"children":[["a"],["b"]]}]}]}],
            "page":{"page":"workspace","settingsSection":"general","presentation":"settings"},
            "capabilities":{"pages":["settings"],"settingsSections":[],"layoutActions":[],"windowActions":[]}}
        })
    );
    context.window = Some(WindowContext {
        x: f64::NAN,
        ..Default::default()
    });
    assert_eq!(
        reply(&context),
        json!({"type":"response","requestId":"q","error":"Invalid client context"})
    );
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
#[test]
fn unsupported_platform_never_starts_a_connection() {
    let client = desktop_core::Client::new("http://127.0.0.1", None).unwrap();
    assert!(start(client).is_none());
}
