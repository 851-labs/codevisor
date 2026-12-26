use super::*;

fn client() -> Client {
    Client::new("http://127.0.0.1", None).unwrap()
}

fn target() -> CallTarget {
    CallTarget {
        server_id: "local".into(),
        session_id: "ABC".into(),
        name: "Bot".into(),
        is_archived: false,
    }
}

#[test]
fn a_click_requires_the_same_bot_and_connection_but_uses_the_current_roster_name() {
    let center = VoiceCallCenter::idle();
    let original = client();
    let origin = CallLauncher::for_bot(original.clone(), "bot", target(), true).origin;
    let resolve = |client: Client, id: &str, target: CallTarget, enabled| {
        origin.revalidate(
            &center,
            Some(CallLauncher::for_bot(client, id, target, enabled)),
        )
    };
    let mut renamed = target();
    renamed.name = "Renamed".into();
    renamed.session_id = "abc".into();
    let current = resolve(original.clone(), "BOT", renamed, true).unwrap();
    assert_eq!(current.origin.target.name, "Renamed");
    assert!(origin.revalidate(&center, None).is_none());
    assert!(resolve(client(), "bot", target(), true).is_none());
    assert!(resolve(original.clone(), "replacement", target(), true).is_none());
    assert!(resolve(original.clone(), "bot", target(), false).is_none());
    for unavailable in [
        CallTarget {
            server_id: "other".into(),
            ..target()
        },
        CallTarget {
            session_id: "other".into(),
            ..target()
        },
        CallTarget {
            is_archived: true,
            ..target()
        },
    ] {
        assert!(resolve(original.clone(), "bot", unavailable, true).is_none());
    }
}

#[test]
fn calls_are_gated_and_failures_follow_only_the_called_chat() {
    let mut center = VoiceCallCenter::idle();
    let mut target = target();
    target.is_archived = true;
    assert!(!center.can_start(&target, true));
    target.is_archived = false;
    assert!(!center.can_start(&target, false));
    assert!(center.can_start(&target, true));
    let (mute, control) = watch::channel(false);
    let launcher = CallLauncher::for_bot(client(), "bot", target.clone(), true);
    center.state = State::Calling(Call {
        portrait: None,
        origin: Arc::new(launcher.origin.clone()),
        session: Session::Connecting,
        meter: Meter::default(),
        mute,
        _watch: Task::ready(()),
    });
    assert_eq!(center.status(), Some(Status::Connecting));
    let repeated = launcher.origin.revalidate(&center, Some(launcher.clone()));
    assert!(repeated.is_none());
    target.session_id = "abc".into();
    assert!(!center.can_start(&target, true));
    target.server_id = "another".into();
    assert!(center.can_start(&target, true));
    target.session_id = "DEF".into();
    assert!(center.can_start(&target, true));
    center.disconnect(Some("refused".into()));
    assert!(control.has_changed().is_err());
    assert_eq!(center.status(), None);
    assert_eq!(center.failure("abc"), Some("refused"));
    assert_eq!(center.failure("DEF"), None);
    assert_eq!(center.failure_for("local", "abc"), Some("refused"));
    assert_eq!(center.failure_for("another", "abc"), None);
    assert_eq!(
        launcher.origin.failure(&center).unwrap().as_ref(),
        "refused"
    );
}

#[test]
fn the_banner_and_its_dismissal_are_scoped_to_the_failed_attempt() {
    let mut center = VoiceCallCenter::idle();
    let original = CallLauncher::for_bot(client(), "bot", target(), true);
    let failed = || State::Failed {
        origin: original.origin.clone(),
        message: "refused".into(),
    };
    center.state = failed();
    let message = original.origin.failure(&center).unwrap().clone();
    assert!(center.is_current_failure(&message));
    let replacement = CallLauncher::for_bot(original.client.clone(), "other", target(), true);
    let reconnected = CallLauncher::for_bot(client(), "bot", target(), true);
    assert!(replacement.origin.failure(&center).is_none());
    assert!(reconnected.origin.failure(&center).is_none());
    center.state = failed();
    assert!(!center.is_current_failure(&message));
}

#[test]
fn a_failed_call_follows_the_bot_after_reconnecting_to_its_installation() {
    let mut center = VoiceCallCenter::idle();
    let launch = |installation: &str, id: &str, target: CallTarget, enabled| {
        CallLauncher::for_bot(client(), id, target, enabled).with_installation(installation)
    };
    let original = launch("installation", "bot", target(), true);
    center.state = State::Failed {
        origin: original.origin.clone(),
        message: "interrupted".into(),
    };
    let renamed = CallTarget {
        name: "Renamed".into(),
        session_id: "abc".into(),
        ..target()
    };
    let recovered = launch("installation", "BOT", renamed, false);
    assert!(!recovered.can_start(&center));
    assert_eq!(
        recovered.origin.failure(&center).map(AsRef::as_ref),
        Some("interrupted")
    );
    assert!(
        original
            .origin
            .revalidate(&center, Some(launch("installation", "bot", target(), true)))
            .is_none()
    );
    for other in [
        launch("another", "bot", target(), true),
        launch("", "bot", target(), true),
        launch("installation", "different", target(), true),
        launch(
            "installation",
            "bot",
            CallTarget {
                session_id: "def".into(),
                ..target()
            },
            true,
        ),
        launch(
            "installation",
            "bot",
            CallTarget {
                server_id: "other".into(),
                ..target()
            },
            true,
        ),
        launch(
            "installation",
            "bot",
            CallTarget {
                is_archived: true,
                ..target()
            },
            true,
        ),
    ] {
        assert!(other.origin.failure(&center).is_none());
    }
}

#[test]
fn an_old_panel_cannot_act_on_a_second_call_even_to_the_same_bot() {
    let mut center = VoiceCallCenter::idle();
    let launcher = CallLauncher::for_bot(client(), "bot", target(), true);
    let start = || {
        State::Calling(Call {
            portrait: None,
            origin: Arc::new(launcher.origin.clone()),
            session: Session::Connecting,
            meter: Meter::default(),
            mute: watch::channel(false).0,
            _watch: Task::ready(()),
        })
    };
    center.state = start();
    let request = OpenChat(center.call().unwrap().origin.clone());
    let (connection, chat) = request.resolve(&center).unwrap();
    assert_eq!(connection, launcher.client.connection_id());
    assert_eq!(center.active_connection(), Some(connection));
    assert_eq!(chat, &target());
    center.disconnect(None);
    assert!(request.resolve(&center).is_none());
    assert!(center.active_connection().is_none());
    center.state = start();
    assert!(!request.current(&center));
    assert!(request.resolve(&center).is_none());
    assert!(OpenChat(center.call().unwrap().origin.clone()).current(&center));
}

#[test]
fn connecting_mute_is_disabled_without_focus_or_activation_actions() {
    use gpui::{AccessibleAction, Role, accesskit::Node};
    let mut node = Node::new(Role::Button);
    node.add_action(AccessibleAction::Focus);
    node.add_action(AccessibleAction::Click);
    view::disable_mute(&mut node);
    assert!(node.is_disabled());
    assert!(!node.supports_action(AccessibleAction::Focus));
    assert!(!node.supports_action(AccessibleAction::Click));
}
