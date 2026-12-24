use super::protocol::*;
use std::sync::Arc;

#[test]
fn the_wire_contract_is_session_scoped_and_read_only() {
    let id = uuid::Uuid::parse_str("38ace16e-d79d-4cd6-9fb1-5d3c783bca10").unwrap();
    assert_eq!(path(id), format!("/v1/live-preview/socket?sessionId={id}"));
    assert_eq!(
        serde_json::to_value(Command::Watch { dimension: 720 }).unwrap(),
        serde_json::json!({"type":"watch", "dimension":720})
    );
    assert_eq!(
        serde_json::to_value(Command::Unwatch).unwrap(),
        serde_json::json!({"type":"unwatch"})
    );
    assert!(matches!(
        Message::parse(br#"{"type":"tool","tool":"browser"}"#),
        Some(Message::Tool {
            tool: PreviewTool::Browser
        })
    ));
    assert!(matches!(
        Message::parse(br#"{"type":"status","state":"active"}"#),
        Some(Message::Status {
            state: State::Active,
            ..
        })
    ));
    assert!(
        matches!(Message::parse(br#"{"type":"frame","data":"image"}"#), Some(Message::Frame {data}) if data == "image")
    );
    for value in [
        r#"{"type":"status","state":"other"}"#,
        r#"{"type":"tool","tool":"shell"}"#,
        r#"{"type":"frame","data":12}"#,
        r#"{"type":"navigate"}"#,
    ] {
        assert!(Message::parse(value.as_bytes()).is_none());
    }
    assert!(Message::parse(&vec![b'x'; 4 * 1024 * 1024 + 1]).is_none());
}

#[test]
fn watch_tracks_the_active_session_and_dismissal_lasts_until_activity_resumes() {
    use Command::*;
    let mut stream = Subscription::default();
    let mut settings = Settings::default();
    assert!(stream.configure(settings).is_empty());
    stream.status(State::Active, "Visible page".into(), "".into());
    assert_eq!(stream.preview.title, "Visible page");
    assert_eq!(stream.configure(settings), [Watch { dimension: 1280 }]);
    settings.dimension = 40;
    assert_eq!(stream.configure(settings), [Watch { dimension: 320 }]);
    settings.paused = true;
    assert_eq!(stream.configure(settings), [Unwatch]);
    settings.paused = false;
    settings.dimension = 2200;
    assert_eq!(stream.configure(settings), [Watch { dimension: 1920 }]);
    settings.dismissed = Some(stream.preview.stream);
    assert_eq!(stream.configure(settings), [Unwatch]);
    stream.status(State::Active, "Other tab".into(), "".into());
    assert!(stream.configure(settings).is_empty());
    stream.status(State::Idle, "".into(), "".into());
    assert!(stream.configure(settings).is_empty());
    stream.status(
        State::Active,
        "Bearer secret".into(),
        "https://example.test/read?q=term".into(),
    );
    assert_eq!(stream.preview.title, "example.test");
    assert_eq!(stream.configure(settings), [Watch { dimension: 1920 }]);
    stream.status(
        State::Stopped,
        "Account".into(),
        "https://example.test/?token=secret".into(),
    );
    assert_eq!(stream.preview.title, "Browser");
    assert_eq!(stream.configure(settings), [Unwatch]);
}

#[test]
fn a_reconnect_does_not_reopen_a_dismissed_preview() {
    let mut subscription = Subscription::default();
    subscription.status(State::Active, "Work".into(), "".into());
    let dismissed = Settings {
        dismissed: Some(subscription.preview.stream),
        ..Default::default()
    };
    subscription.disconnect();
    subscription.status(State::Active, "Work".into(), "".into());
    assert!(subscription.configure(dismissed).is_empty());
    subscription.status(State::Stopped, String::new(), String::new());
    subscription.status(State::Active, "Next".into(), "".into());
    assert_eq!(
        subscription.configure(dismissed),
        [Command::Watch { dimension: 1280 }]
    );
}

#[test]
fn a_decode_from_before_reload_or_disconnect_cannot_replace_the_current_frame() {
    let mut sub = Subscription::default();
    let mut settings = Settings::default();
    let frame = || {
        Arc::new(gpui::RenderImage::new([image::Frame::new(
            image::RgbaImage::new(4, 4),
        )]))
    };
    sub.status(State::Active, String::new(), String::new());
    sub.configure(settings);
    let old = sub.epoch().unwrap();
    assert!(sub.accept(old, frame()));
    settings.reload = 1;
    assert_eq!(
        sub.configure(settings),
        [Command::Unwatch, Command::Watch { dimension: 1280 }]
    );
    assert!(sub.preview.frame.is_none());
    assert!(!sub.accept(old, frame()));
    let current = sub.epoch().unwrap();
    assert!(sub.accept(current, frame()));
    sub.disconnect();
    assert!(sub.preview.frame.is_none());
    assert!(!sub.accept(current, frame()));
}

#[test]
fn restored_dismissal_waits_for_an_explicit_end_even_before_the_first_active_status() {
    for end in [State::Idle, State::Inactive, State::Stopped] {
        let mut settings = Settings::initial(true);
        let mut stream = Subscription::default();
        stream.disconnect();
        assert!(!settings.resume_after(&stream.preview));
        stream.status(State::Active, String::new(), String::new());
        assert!(stream.configure(settings).is_empty());
        stream.disconnect();
        stream.status(State::Active, String::new(), String::new());
        assert!(stream.configure(settings).is_empty());

        stream.status(end, String::new(), String::new());
        stream.status(State::Active, String::new(), String::new());
        assert!(settings.resume_after(&stream.preview));
        assert_eq!(
            stream.configure(settings),
            [Command::Watch { dimension: 1280 }]
        );
        assert_eq!(settings.dismissed, None);

        let mut reopened = Subscription::default();
        let mut settings = Settings::initial(true);
        reopened.status(end, String::new(), String::new());
        assert!(settings.resume_after(&reopened.preview));
        assert!(reopened.configure(settings).is_empty());
    }
}
