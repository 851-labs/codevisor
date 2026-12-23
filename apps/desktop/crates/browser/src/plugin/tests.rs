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
        "//example.org/v1/plugins/apps/view%2F1?token=secret",
        "http://localhost:9999/v1/plugins/apps/view%2F1?token=secret",
        "http://user@localhost:4332/v1/plugins/apps/view%2F1?token=secret",
        "/v1/plugins/apps/another?token=secret",
        "/v1/plugins/apps/view%2F1?token=",
        "/v1/plugins/apps/view%2F1?token=a&token=b",
        "/v1/plugins/apps/view%2F1?token=a#redirect",
        PANE,
    ] {
        assert!(app().resolve(BASE, path, true, None).is_none(), "{path}");
    }
    for path in [
        APP,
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
    assert!(events.allow(
        "https://server.test/v1/plugins/panes/session/frame",
        Frame::Child
    ));
    for denied in [
        ("file:///tmp", Frame::Child),
        (&shell, Frame::Popup),
        ("https://server.test/v1/sessions", Frame::Main),
        ("https://example.net/", Frame::Response),
        ("https://example.net/?token=secret", Frame::Popup),
    ] {
        assert!(!events.allow(denied.0, denied.1));
    }
    assert!(receiver.is_empty());
    assert!(!events.allow("https://example.net/", Frame::Popup));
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
