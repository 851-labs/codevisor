use super::*;
use serde_json::json;

const BASE: &str = "http://localhost:4332";
const PANE: &str = "/v1/plugins/panes/scoped.launch/";
const APP: &str = "/v1/plugins/apps/view%2F1?token=scoped.launch";

fn app() -> Plugin {
    Plugin::from_pane("plugin-app".into(), "app".into(), Some("view/1".into())).unwrap()
}

fn pane() -> Plugin {
    Plugin::from_pane("plugin:example/api".into(), "my board".into(), None).unwrap()
}

fn tab() -> desktop_core::navigation::Pane {
    serde_json::from_value(json!({
        "id": "pane", "workspaceId": "ws", "providerId": "plugin-app", "paneType": "app",
        "title": "Example", "resourceKind": "app-view", "resourceId": "view/1",
        "metadata": r#"{"viewId":"view/1","serverId":"example","machineId":"cloud:test","serverName":"Demo","toolName":"list","resourceUri":"ui://demo/list"}"#,
        "revision": 1, "createdAt": "2026-01-01T00:00:00Z"
    }))
    .unwrap()
}

#[test]
fn incomplete_or_ambiguous_app_identity_cannot_launch_a_pane() {
    let mut descriptor = tab();
    let mut resource: serde_json::Value =
        serde_json::from_str(descriptor.metadata.as_deref().unwrap()).unwrap();
    for (key, value) in [
        ("machineId", json!(" ")),
        ("serverName", json!(null)),
        ("serverId", json!("..")),
        ("toolName", json!(false)),
        ("resourceUri", json!(null)),
    ] {
        let old = std::mem::replace(&mut resource[key], value);
        descriptor.metadata = Some(resource.to_string());
        assert!(
            matches!(Plugin::from_tab(&descriptor, None), Err(Failure::Missing)),
            "{key}"
        );
        resource[key] = old;
    }
    resource["machineId"] = json!(null);
    descriptor.metadata = Some(resource.to_string());
    assert!(Plugin::from_tab(&descriptor, None).is_ok());
}

#[test]
fn workspace_panes_and_hosted_apps_use_different_launch_contexts() {
    let mut descriptor = tab();
    let app = Plugin::from_tab(&descriptor, None).unwrap();
    assert_eq!(
        PluginDisplay::for_plugin(&app).unwrap().mode,
        PluginDisplayMode::Fullscreen
    );
    let resource = PluginAppResource::from_tab(&descriptor).unwrap();
    assert_eq!(resource.machine_id.as_deref(), Some("cloud:test"));
    assert_eq!(resource.server_name, "Demo");
    let mut app = resource.plugin(PluginDisplayMode::Pip).unwrap();
    let Plugin::App { host, .. } = &mut app else {
        panic!("missing app")
    };
    *host = HostModes::Workspace;
    assert_eq!(app.token_body(true), json!({}));
    let launch = app.resolve(BASE, APP, false, None).unwrap();
    let query = launch
        .url
        .query_pairs()
        .collect::<std::collections::HashMap<_, _>>();
    assert_eq!(query["displayMode"], "pip");
    assert_eq!(query["modes"], "inline,fullscreen,pip");
    descriptor.resource_id = Some("other".into());
    assert!(matches!(
        Plugin::from_tab(&descriptor, None),
        Err(Failure::Missing)
    ));
    descriptor.resource_id = Some("view/1".into());
    descriptor.resource_kind = None;
    assert!(matches!(
        Plugin::from_tab(&descriptor, None),
        Err(Failure::Missing)
    ));
    descriptor.provider_id = "plugin:board".into();
    descriptor.pane_type = "canvas".into();
    let pane = Plugin::from_tab(&descriptor, Some("/work".into())).unwrap();
    assert_eq!(
        pane.token_body(true),
        json!({"themeMode":"dark","workspaceId":"ws"})
    );
}

#[test]
fn chat_messages_are_bound_to_the_launched_app_and_never_an_ordinary_pane() {
    let launch = app().resolve(BASE, APP, false, None).unwrap();
    let pane = pane().resolve(BASE, PANE, false, None).unwrap();
    let payload =
        |view: &str, text: &str| json!({"type":"message", "viewId":view,"text":text}).to_string();
    let valid = payload("view/1", "  One\n\nTwo ");
    assert!(matches!(launch.message(launch.url.as_str(), &valid),
        Some(Message::Chat { view_id, text }) if view_id == "view/1" && text == "One\n\nTwo"));
    assert!(pane.message(pane.url.as_str(), &valid).is_none());
    assert!(launch.message("https://other.test/", &valid).is_none());
    for invalid in [
        payload("view/2", "Hi"),
        payload("view/1", "   "),
        payload("view/1", "a\0b"),
        payload("view/1", "scoped%252Elaunch"),
        payload("view/1", "Bearer secret"),
        payload("view/1", &"x".repeat(32768)),
    ] {
        assert!(launch.message(launch.url.as_str(), &invalid).is_none());
    }
}

#[test]
fn plugin_layout_reports_are_typed_and_bound_content_height() {
    let launch = app().resolve(BASE, APP, false, None).unwrap();
    let receive = |data: &str| launch.message(launch.url.as_str(), data);
    let mut display = PluginDisplay::default();
    for (height, expected) in [(0., 80), (300.1, 301), (1000., 720)] {
        let payload = json!({"type":"size", "height":height});
        let Some(Message::Layout(update)) = receive(&payload.to_string()) else {
            panic!()
        };
        display.update(update);
        assert_eq!(display.height, expected);
    }
    for payload in [
        r#"{"type":"appModes","modes":["pip","unknown",42,"inline"]}"#,
        r#"{"type":"prefersBorder","value":false}"#,
    ] {
        let Some(Message::Layout(update)) = receive(payload) else {
            panic!()
        };
        display.update(update);
    }
    assert!(display.supports(PluginDisplayMode::Pip));
    assert!(!display.supports(PluginDisplayMode::Fullscreen));
    assert_eq!(display.prefers_border, Some(false));
    assert!(matches!(
        receive(r#"{"type":"displayMode","mode":"pip","requestId":"display-mode-42"}"#),
        Some(Message::Display(PluginDisplayMode::Pip, Some(id))) if id == "display-mode-42"
    ));
    for invalid in [
        r#"{"type":"prefersBorder","value":1}"#,
        r#"{"type":"size","height":"100"}"#,
        r#"{"type":"displayMode","mode":"window"}"#,
    ] {
        assert!(receive(invalid).is_none());
    }
}

#[test]
fn workspace_records_select_their_distinct_escaped_token_routes() {
    assert_eq!(app().token_path(), "/v1/plugins/apps/view%2F1/token");
    assert_eq!(
        pane().token_path(),
        "/v1/plugins/example%2Fapi/panes/my%20board/token"
    );
    for (provider, kind, id) in [
        ("plugin-app", "app", None),
        ("plugin-app", "app", Some("..")),
        ("plugin:..", "board", None),
        ("plugin:", "board", None),
        ("codevisor", "app", Some("view")),
        ("plugin:example", "", None),
    ] {
        assert!(Plugin::from_pane(provider.into(), kind.into(), id.map(String::from)).is_err());
    }
}

#[test]
fn launch_preserves_scoped_token_and_supplies_real_desktop_display() {
    let launch = app().resolve(BASE, APP, true, Some("en_US")).unwrap();
    assert_eq!(
        launch.url.as_str(),
        "http://localhost:4332/v1/plugins/apps/view%2F1?token=scoped.launch&theme=dark&displayMode=fullscreen&modes=fullscreen&platform=desktop&maxHeight=720&locale=en-US"
    );
    let launch = pane().resolve(BASE, PANE, false, None).unwrap();
    assert_eq!(launch.url.path(), "/v1/plugins/panes/scoped.launch/");
    assert!(launch.url.query().unwrap().starts_with("theme=light&"));
    assert!(launch.is_shell(&launch.url));
    assert!(!launch.is_shell(&launch.url.join("frame").unwrap()));
}

#[test]
fn launch_cannot_switch_origin_workflow_or_resource() {
    for path in [
        "http://localhost:4332/v1/plugins/apps/view%2F1?token=secret",
        "//localhost:4332/v1/plugins/apps/view%2F1?token=secret",
        "v1/plugins/apps/view%2F1?token=secret",
        "/v1/plugins/apps/other/../view%2F1?token=secret",
        "/v1/plugins/apps/other/%2E./view%2F1?token=secret",
        "//example.org/v1/plugins/apps/view%2F1?token=secret",
        "http://localhost:9999/v1/plugins/apps/view%2F1?token=secret",
        "http://user@localhost:4332/v1/plugins/apps/view%2F1?token=secret",
        "/v1/plugins/apps/another?token=secret",
        "/v1/plugins/apps/view%2F1&other?token=secret",
        "/v1/plugins/apps/view%2F1?token=",
        "/v1/plugins/apps/view%2F1?token=a&token=b",
        "/v1/plugins/apps/view%2F1?token=a#redirect",
        PANE,
    ] {
        assert!(app().resolve(BASE, path, true, None).is_none(), "{path}");
    }
    for path in [
        APP,
        "/v1/plugins/panes/other/../secret/",
        "/v1/plugins/panes/secret/frame",
        "/v1/plugins/panes/secret/?to=x",
    ] {
        assert!(pane().resolve(BASE, path, false, None).is_none(), "{path}");
    }
}

#[test]
fn only_the_launched_shell_can_update_a_title_or_open_a_link() {
    let launch = pane().resolve(BASE, PANE, false, None).unwrap();
    let title = r#"{"type":"setTitle","value":"  Board  "}"#;
    let source = launch.url.as_str();
    assert!(matches!(launch.message(source, title), Some(Message::Title(s)) if s == "Board"));
    for kind in [
        "openPluginSettings",
        "pluginSettings",
        "managePublisher",
        "blockPublisher",
    ] {
        let payload = json!({"type":kind, "serverId":"example", "publisher":"test.example"});
        assert!(launch.message(source, &payload.to_string()).is_none());
    }
    for other in [
        "http://localhost:4332/",
        "http://localhost:4332/v1/plugins/panes/other/",
        "http://localhost:4332/v1/plugins/panes/scoped.launch/frame",
        "https://example.org/",
    ] {
        assert!(launch.message(other, title).is_none());
    }
    let link = r#"{"type":"openLink","url":"https://docs.example.org/"}"#;
    assert!(
        matches!(launch.message(source, link), Some(Message::Open(url)) if url.host_str() == Some("docs.example.org"))
    );
    let session =
        r#"{"type":"openUrl","value":"codevisor://session/9690C0BF-BC27-4C58-B70F-3A524A88A31F"}"#;
    assert!(
        matches!(launch.message(source, session), Some(Message::Session(id)) if id == "9690c0bf-bc27-4c58-b70f-3a524a88a31f")
    );
}

#[test]
fn neither_kind_of_credential_can_be_reflected_to_the_host() {
    for (plugin, path) in [(app(), APP), (pane(), PANE)] {
        let launch = plugin.resolve(BASE, path, false, None).unwrap();
        let source = launch.url.as_str();
        for value in [
            source,
            "scoped.launch",
            "https://example.org/scoped.launch",
            "https://example.org/data?item=scoped%2Elaunch",
            "https://example.org/v1/plugins/panes/newtoken/",
            "https://example.org/?redirect=scoped%252Elaunch",
            "https://example.org/?a&next=%26next=scoped%252Elaunch",
            "mailto:hello@example.org?body=token%3Danother",
            "https://example.org/?token=other",
        ] {
            let title = json!({"type": "setTitle", "value": value}).to_string();
            assert!(launch.message(source, &title).is_none());
            assert!(launch.external(value).is_none());
        }
        for value in [
            "javascript:alert(1)",
            "data:text/html,x",
            "file:///etc/passwd",
            "codevisor://settings",
            "https://user:pass@example.org/",
            "http://localhost:4332/v1/sessions",
        ] {
            assert!(launch.external(value).is_none());
        }
    }
}

#[test]
fn plugin_navigation_keeps_the_shell_fixed_and_only_opens_safe_external_links() {
    let (sender, receiver) = async_channel::unbounded();
    use crate::navigation::Snapshot;
    use crate::platform::{Config, Event, Events, Frame};
    let launch = pane()
        .resolve(
            "https://server.test",
            "/v1/plugins/panes/secret/",
            false,
            None,
        )
        .unwrap();
    let shell = launch.url.to_string();
    let events = Events::new(
        sender,
        &Config::Plugin {
            launch,
            pane_id: "p".into(),
            dark: false,
        },
    );
    assert!(events.allow(&shell, Frame::Main));
    let popup = Frame::Popup(crate::BrowserLinkDestination::ForegroundTab);
    for blocked in [
        "",
        "about:blank",
        &shell,
        "https://example.net/?token=secret",
    ] {
        assert!(events.begin_popup(blocked, popup).is_none());
    }
    assert!(receiver.is_empty());
    assert!(events.begin_popup("https://example.net/", popup).is_none());
    assert!(
        matches!(receiver.try_recv(), Ok(Event::Plugin(Message::Open(url))) if url.host_str() == Some("example.net"))
    );
    assert!(events.allow(
        "https://server.test/v1/plugins/panes/session/frame",
        Frame::Child
    ));
    for denied in [
        ("file:///tmp", Frame::Child),
        (
            "https://elsewhere.test/v1/plugins/panes/session/frame",
            Frame::Child,
        ),
        (
            "http://server.test/v1/plugins/panes/session/frame",
            Frame::Child,
        ),
        (
            "https://server.test/v1/plugins/apps/view/frame",
            Frame::Child,
        ),
        (&shell, Frame::Child),
        (
            &shell,
            Frame::Popup(crate::BrowserLinkDestination::ForegroundTab),
        ),
        ("https://server.test/v1/sessions", Frame::Main),
        ("https://example.net/", Frame::Response),
        (
            "https://example.net/?token=secret",
            Frame::Popup(crate::BrowserLinkDestination::BackgroundTab),
        ),
    ] {
        assert!(!events.allow(denied.0, denied.1));
    }
    assert!(receiver.is_empty());
    assert!(!events.allow(
        "https://example.net/",
        Frame::Popup(crate::BrowserLinkDestination::Window)
    ));
    assert!(
        matches!(receiver.try_recv(), Ok(Event::Plugin(Message::Open(url))) if url.host_str() == Some("example.net"))
    );
    events.state(Snapshot {
        url: shell.clone(),
        title: shell,
        ..Default::default()
    });
    assert!(
        matches!(receiver.try_recv(), Ok(Event::State(state)) if state.url.is_empty() && state.title.is_empty())
    );
}

#[test]
fn only_the_expected_loopback_twin_can_serve_a_scoped_app_frame() {
    use crate::platform::{Config, Events, Frame};
    let (sender, receiver) = async_channel::unbounded();
    let events = Events::new(
        sender,
        &Config::Plugin {
            launch: app().resolve(BASE, APP, false, None).unwrap(),
            pane_id: "test".into(),
            dark: false,
        },
    );
    let frame = "http://127.0.0.1:4332/v1/plugins/apps/view%2F1/frame?token=session.key";
    assert!(events.allow("about:srcdoc", Frame::Child));
    assert!(events.allow(frame, Frame::Child));
    assert!(!events.allow(frame, Frame::Main));
    for wrong in [
        frame.replace(":4332", ":4333"),
        frame.replace("127.0.0.1", "127.0.0.2"),
        frame.replace("view%2F1", "other"),
        frame.replace("/frame", "/tools/list"),
        frame.replace("http:", "https:"),
        frame.replace("/v1/", "/mount/v1/"),
    ] {
        assert!(!events.allow(&wrong, Frame::Child), "{wrong}");
    }
    assert!(receiver.is_empty());
}

#[test]
fn settings_do_not_follow_a_replaced_plugin_or_its_reconnected_machine() {
    let client = Client::new(BASE, None).unwrap();
    let changed = Client::new(BASE, None).unwrap();
    let mut descriptor = tab();
    let app = PluginAppResource::from_tab(&descriptor).unwrap();
    let target = PluginSettings::from_tab(&client, &descriptor).unwrap();
    assert!(target.matches_app(&app, client.connection_id()));
    assert!(!target.matches_app(&app, changed.connection_id()));
    assert!(target.matches_tab(&client, &descriptor));
    assert!(!target.matches_tab(&changed, &descriptor));
    let mut other = app.clone();
    other.server_id = "other".into();
    assert!(!target.matches_app(&other, client.connection_id()));
    descriptor.metadata = Some(serde_json::to_string(&other).unwrap());
    assert!(!target.matches_tab(&client, &descriptor));
    other.server_id = app.server_id.clone();
    other.view_id = "replacement".into();
    assert!(!target.matches_app(&other, client.connection_id()));
}

#[test]
fn plugin_pane_controls_exclude_ordinary_browsers_and_unbound_app_views() {
    let client = Client::new(BASE, None).unwrap();
    let mut descriptor = tab();
    descriptor.metadata = None;
    assert!(PluginSettings::from_tab(&client, &descriptor).is_none());
    descriptor.provider_id = "codevisor".into();
    descriptor.pane_type = "browser".into();
    assert!(PluginSettings::from_tab(&client, &descriptor).is_none());
    descriptor.provider_id = "plugin:events".into();
    descriptor.pane_type = "log".into();
    let target = PluginSettings::from_tab(&client, &descriptor).unwrap();
    assert_eq!(target.server_id(), "events");
    assert!(target.matches_tab(&client, &descriptor));
    descriptor.pane_type = "other".into();
    assert!(!target.matches_tab(&client, &descriptor));
    assert!(!target.matches_app(
        &PluginAppResource::from_tab(&tab()).unwrap(),
        client.connection_id()
    ));
}
