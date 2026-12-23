use super::*;
use ChatAttentionKind::{ActionRequired, Finished};

const SESSION: &str = "4d875277-c3ce-427d-bfd4-7cffdb7d83c9";

fn event(kind: ChatAttentionKind) -> ChatAttentionEvent {
    ChatAttentionEvent {
        session_id: SESSION.into(),
        server_id: "machine-a".into(),
        session_title: "Fix search".into(),
        kind,
        bot_message: None,
    }
}

fn manager() -> (ChatNotificationManager, mpsc::UnboundedReceiver<Command>) {
    let (commands, queue) = mpsc::unbounded_channel();
    (ChatNotificationManager { commands }, queue)
}

#[test]
fn authorization_requires_both_switches_and_disabled_chats_do_nothing() {
    let (manager, mut queue) = manager();
    let mut settings = SettingsPreferences {
        notifications_enabled: false,
        ..Default::default()
    };
    manager.prepare_authorization_if_needed(&settings);
    manager.deliver(event(Finished), &settings, false);
    settings.notifications_enabled = true;
    settings.system_notifications_enabled = false;
    manager.prepare_authorization_if_needed(&settings);
    assert!(queue.is_empty());
    settings.system_notifications_enabled = true;
    settings.notification_sounds_enabled = false;
    manager.prepare_authorization_if_needed(&settings);
    assert!(matches!(queue.try_recv(), Ok(Command::Prepare)));
}

#[test]
fn enabled_events_always_clear_and_independently_select_sound_and_banner() {
    let (manager, mut queue) = manager();
    for (active, system, sounds, banner_expected, sound_expected) in [
        (true, true, true, false, Some("action.wav")),
        (true, true, false, false, None),
        (false, false, true, false, Some("action.wav")),
        (false, true, false, true, None),
        (false, true, true, true, Some("action.wav")),
    ] {
        let settings = SettingsPreferences {
            system_notifications_enabled: system,
            notification_sounds_enabled: sounds,
            action_required_sound_path: "action.wav".into(),
            ..Default::default()
        };
        manager.deliver(event(ActionRequired), &settings, active);
        let Command::Deliver {
            session,
            banner,
            sound,
        } = queue.try_recv().unwrap()
        else {
            panic!()
        };
        assert_eq!(session, SESSION);
        assert_eq!(sound.as_deref(), sound_expected);
        assert_eq!(banner.is_some(), banner_expected);
        if let Some(banner) = banner {
            assert_eq!(banner.title, "Action required");
            assert_eq!(banner.body, "Fix search");
            assert_eq!(banner.target.unwrap().server_id, "machine-a");
        }
    }
}

#[test]
fn bot_previews_use_the_chat_as_title_and_avoid_empty_attachment_lines() {
    for (text, names, body) in [
        ("Done", vec![], "Done"),
        ("", vec!["a.png"], "📎 a.png"),
        ("Done", vec!["a.png", "b.txt"], "Done\n📎 a.png, b.txt"),
    ] {
        let mut chat = event(Finished);
        chat.session_title.clear();
        chat.bot_message = Some(BotMessagePreview {
            text: text.into(),
            attachment_names: names.into_iter().map(String::from).collect(),
        });
        let banner = Banner::chat(chat);
        assert_eq!(banner.title, "Chat");
        assert_eq!(banner.body, body);
    }
}

#[tokio::test]
async fn explicit_test_ignores_delivery_switches_and_reports_backend_result() {
    let (manager, mut queue) = manager();
    for (sounds, accepted) in [(true, false), (false, true)] {
        let settings = SettingsPreferences {
            notifications_enabled: false,
            system_notifications_enabled: false,
            notification_sounds_enabled: sounds,
            chat_finished_sound_path: "done.wav".into(),
            ..Default::default()
        };
        let (sent, ()) = tokio::join!(manager.send_test_notification(Finished, &settings), async {
            let Command::Test {
                banner,
                sound,
                reply,
            } = queue.recv().await.unwrap()
            else {
                panic!()
            };
            assert_eq!(banner.title, "Chat finished");
            assert_eq!(banner.body, "Notification Test");
            assert!(banner.target.is_none());
            assert_eq!(sound.as_deref(), sounds.then_some("done.wav"));
            reply.send(accepted).unwrap();
        });
        assert_eq!(sent, accepted);
    }
}

#[test]
fn activation_rejects_invalid_session_ids_and_preserves_the_server() {
    let (sender, mut receiver) = mpsc::unbounded_channel();
    for id in ["invalid", SESSION] {
        Activation {
            session_id: id.into(),
            server_id: "machine-b".into(),
        }
        .dispatch(&sender);
    }
    let target = receiver.try_recv().unwrap();
    assert_eq!(target.session_id, SESSION);
    assert_eq!(target.server_id, "machine-b");
    assert!(receiver.is_empty());
}
