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

#[test]
fn diagnostic_output_omits_chat_titles_and_reply_content() {
    let mut chat = event(Finished);
    let preview = BotMessagePreview {
        text: "private reply".into(),
        attachment_names: vec!["sensitive.txt".into()],
    };
    let debug = format!("{preview:?}");
    chat.bot_message = Some(preview);
    let all = format!("{chat:?} {debug}");
    assert!(all.contains("Finished"));
    for hidden in [
        "private reply",
        "sensitive.txt",
        "Fix search",
        SESSION,
        "machine-a",
    ] {
        assert!(!all.contains(hidden));
    }
}

fn manager() -> (ChatNotificationManager, mpsc::UnboundedReceiver<Command>) {
    let (commands, queue) = mpsc::unbounded_channel();
    let profile = Profile::new(Path::new("profiles/one")).id;
    (ChatNotificationManager { profile, commands }, queue)
}

#[test]
fn authorization_requires_both_switches_and_disabled_chats_do_nothing() {
    let (manager, mut queue) = manager();
    let mut settings = DeliveryPreferences {
        enabled: false,
        ..Default::default()
    };
    manager.prepare_authorization_if_needed(settings);
    manager.deliver(event(Finished), settings, false);
    settings.enabled = true;
    settings.system = false;
    manager.prepare_authorization_if_needed(settings);
    assert!(queue.is_empty());
    settings.system = true;
    settings.sounds = false;
    manager.prepare_authorization_if_needed(settings);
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
        let settings = DeliveryPreferences {
            system,
            sounds,
            action_required: "action.wav",
            ..Default::default()
        };
        manager.deliver(event(ActionRequired), settings, active);
        let Command::Deliver {
            target,
            banner,
            sound,
        } = queue.try_recv().unwrap()
        else {
            panic!()
        };
        assert_eq!(target.activation.session_id, SESSION);
        assert_eq!(target.activation.server_id, "machine-a");
        assert_eq!(sound.as_deref(), sound_expected);
        assert_eq!(banner.is_some(), banner_expected);
        if let Some(banner) = banner {
            assert_eq!(banner.title, "Action required");
            assert_eq!(banner.body, "Fix search");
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
        let banner = Banner::chat(chat.kind, chat.session_title, chat.bot_message);
        assert_eq!(banner.title, "Chat");
        assert_eq!(banner.body, body);
    }
}

#[tokio::test]
async fn explicit_test_ignores_delivery_switches_and_reports_backend_result() {
    let (manager, mut queue) = manager();
    for (sounds, accepted) in [(true, false), (false, true)] {
        let settings = DeliveryPreferences {
            enabled: false,
            system: false,
            sounds,
            finished: "done.wav",
            ..Default::default()
        };
        let mut backend = Probe {
            reject_banners: !accepted,
            ..Default::default()
        };
        let (sent, ()) = tokio::join!(manager.send_test_notification(Finished, settings), async {
            backend.handle(queue.recv().await.unwrap());
        });
        assert_eq!(sent, accepted);
        let (banner, sound) = backend.test.unwrap();
        assert_eq!(banner.title, "Chat finished");
        assert_eq!(banner.body, "Notification Test");
        assert_eq!(sound.as_deref(), sounds.then_some("done.wav"));
        assert!(backend.cleared.is_empty());
        assert!(backend.posted.is_empty());
        assert!(backend.played.is_empty());
    }
}

#[test]
fn invalid_targets_cannot_post_clear_or_open_a_chat() {
    let (manager, queue) = manager();
    for (server, session) in [
        ("machine-b", "invalid"),
        ("", SESSION),
        ("  ", SESSION),
        ("machine\0b", SESSION),
    ] {
        let mut chat = event(Finished);
        chat.server_id = server.into();
        chat.session_id = session.into();
        manager.clear_notifications(server, session);
        manager.deliver(chat, DeliveryPreferences::default(), false);
    }
    assert!(queue.is_empty());
}

#[cfg(target_os = "macos")]
#[test]
fn settings_can_enable_only_the_managers_own_sound_cache() {
    let (manager, mut queue) = manager();
    manager.set_sound_profile(Path::new("profiles/two"));
    assert!(queue.is_empty());
    manager.set_sound_profile(Path::new("profiles/one"));
    assert!(matches!(queue.try_recv(), Ok(Command::ConfigureSounds)));
    for source in [Some("/sounds/alert.wav"), None] {
        let mut response = manager.forget_prepared_sound(source);
        let Command::ForgetSound(actual, reply) = queue.try_recv().unwrap() else {
            panic!()
        };
        assert_eq!(actual.as_deref(), source);
        reply.send(false).unwrap();
        assert!(!response.try_recv().unwrap());
    }
}

#[derive(Default)]
struct Probe {
    requested: bool,
    cleared: Vec<ChatKey>,
    posted: Vec<ChatTarget>,
    test: Option<(Banner, Option<String>)>,
    played: Vec<String>,
    reject_banners: bool,
    reset_result: bool,
}

impl Backend for Probe {
    fn authorization_status(&mut self) -> NotificationAuthorization {
        if self.requested {
            NotificationAuthorization::Denied
        } else {
            NotificationAuthorization::NotDetermined
        }
    }

    fn request_authorization(&mut self) -> NotificationAuthorization {
        self.requested = true;
        self.authorization_status()
    }

    #[cfg(target_os = "macos")]
    fn configure_sounds(&mut self) {
        unreachable!()
    }

    #[cfg(target_os = "macos")]
    fn forget_prepared_sound(&mut self, _: Option<&str>) -> bool {
        unreachable!()
    }

    fn clear(&mut self, key: ChatKey) {
        self.cleared.push(key);
    }

    fn reset(&mut self) -> bool {
        self.reset_result
    }

    fn play(&mut self, path: &str, result: Option<oneshot::Sender<bool>>) {
        self.played.push(path.to_owned());
        if let Some(result) = result {
            let _ = result.send(false);
        }
    }

    fn show(&mut self, banner: Banner, target: Option<ChatTarget>, sound: Option<&str>) -> bool {
        match target {
            Some(target) => self.posted.push(target),
            None => self.test = Some((banner, sound.map(str::to_owned))),
        }
        !self.reject_banners
    }
}

#[test]
fn automatic_and_explicit_clears_use_the_owning_machine_even_without_a_banner() {
    let (manager, mut queue) = manager();
    let mut backend = Probe::default();
    let settings = DeliveryPreferences {
        sounds: false,
        ..Default::default()
    };
    let mut peer = event(Finished);
    peer.server_id = "machine-b".into();
    manager.deliver(event(Finished), settings, false);
    manager.deliver(peer, settings, false);
    manager.deliver(event(ActionRequired), settings, true);
    manager.clear_notifications("machine-b", &SESSION.to_uppercase());
    while let Ok(command) = queue.try_recv() {
        backend.handle(command);
    }

    assert_eq!(backend.posted.len(), 2);
    let first = &backend.posted[0];
    let second = &backend.posted[1];
    assert_eq!(first.activation.server_id, "machine-a");
    assert_eq!(second.activation.server_id, "machine-b");
    assert_ne!(first.key, second.key);
    assert_eq!(
        backend.cleared,
        [first.key, second.key, first.key, second.key]
    );
}

#[test]
fn reset_reports_the_worker_result_without_requesting_authorization() {
    let (manager, mut queue) = manager();
    let mut backend = Probe::default();
    for result in [false, true] {
        backend.reset_result = result;
        let mut response = manager.reset_profile();
        backend.handle(queue.try_recv().unwrap());
        assert_eq!(response.try_recv().unwrap(), result);
    }
    assert!(!backend.requested);
    assert!(queue.is_empty());
}

#[test]
fn rejected_banners_play_the_selected_sound_once_and_previews_report_errors() {
    let (manager, mut queue) = manager();
    let mut backend = Probe {
        reject_banners: true,
        ..Default::default()
    };
    let settings = DeliveryPreferences {
        finished: "finished.wav",
        action_required: "action.wav",
        ..Default::default()
    };
    manager.deliver(event(Finished), settings, false);
    backend.handle(queue.try_recv().unwrap());
    manager.deliver(event(ActionRequired), settings, true);
    backend.handle(queue.try_recv().unwrap());
    let mut preview = manager.preview_sound("missing.wav");
    backend.handle(queue.try_recv().unwrap());
    assert!(!preview.try_recv().unwrap());
    assert_eq!(
        backend.played,
        ["finished.wav", "action.wav", "missing.wav"]
    );
    assert_eq!(backend.posted.len(), 1);
    assert!(!backend.requested);
}

#[test]
fn status_queries_are_passive_and_only_the_request_returns_a_new_decision() {
    let (manager, mut queue) = manager();
    let mut backend = Probe::default();
    let mut initial = manager.authorization_status();
    backend.handle(queue.try_recv().unwrap());
    assert_eq!(
        initial.try_recv().unwrap(),
        NotificationAuthorization::NotDetermined
    );
    assert!(!backend.requested);

    let mut decision = manager.request_authorization();
    backend.handle(queue.try_recv().unwrap());
    assert_eq!(
        decision.try_recv().unwrap(),
        NotificationAuthorization::Denied
    );
    let mut refreshed = manager.authorization_status();
    backend.handle(queue.try_recv().unwrap());
    assert_eq!(
        refreshed.try_recv().unwrap(),
        NotificationAuthorization::Denied
    );
    assert!(queue.is_empty());
}
