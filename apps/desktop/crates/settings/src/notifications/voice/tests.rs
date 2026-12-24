use super::*;

fn start(player: &mut Player, id: &str) -> Turn {
    player.toggle(id, |_, sample| {
        assert!(sample.is_none());
        Task::ready(())
    });
    assert_eq!(player.phase(id), Some(Phase::Loading));
    player.active.as_ref().unwrap().turn.clone()
}

fn ready(player: &mut Player, id: &str) -> Turn {
    let turn = start(player, id);
    let marker = Sample::from(id.as_bytes());
    player.received(turn.clone(), Ok(marker.clone()), |_, sample| {
        assert!(Arc::ptr_eq(&sample, &marker));
        Task::ready(())
    });
    assert_eq!(player.phase(id), Some(Phase::Playing));
    turn
}

#[test]
fn stop_while_loading_rejects_late_results_even_after_restarting_the_same_voice() {
    let mut player = Player::default();
    let first = start(&mut player, "one");
    player.toggle("one", |_, _| panic!("stop must not request a sample"));
    assert!(player.active.is_none());
    let next = start(&mut player, "one");
    player.received(first.clone(), Ok(Sample::from(&b"old"[..])), |_, _| {
        panic!("stale playback")
    });
    player.received(first, Err(anyhow::anyhow!("old")), |_, _| {
        panic!("stale error")
    });
    assert!(player.samples.is_empty());
    assert!(player.error.is_none());
    assert!(Rc::ptr_eq(&player.active.as_ref().unwrap().turn, &next));
}

#[test]
fn completion_and_stop_both_allow_replaying_only_the_matching_cached_sample() {
    let mut player = Player::default();
    let first = ready(&mut player, "one");
    player.finished(&first, Ok(()));
    assert!(player.active.is_none());
    let second = ready(&mut player, "two");
    player.toggle("two", |_, _| panic!("stop must not replay"));
    assert!(player.active.is_none());
    player.toggle("one", |_, sample| {
        assert_eq!(sample.as_deref(), Some(&b"one"[..]));
        Task::ready(())
    });
    player.finished(&first, Ok(()));
    player.finished(&second, Err(anyhow::anyhow!("old")));
    assert_eq!(player.phase("one"), Some(Phase::Playing));
    assert!(player.error.is_none());
}

#[test]
fn failures_end_the_current_turn_without_echoing_the_server_or_poisoning_retries() {
    let mut player = Player::default();
    let turn = start(&mut player, "one");
    let error = desktop_core::ServerError {
        status: reqwest::StatusCode::CONFLICT,
        message: "private detail".into(),
    };
    player.received(turn, Err(error.into()), |_, _| panic!("no sample"));
    assert!(player.active.is_none());
    let message = player.error.as_deref().unwrap();
    assert!(message.contains("API key"));
    assert!(!message.contains("private detail"));
    let retried = ready(&mut player, "one");
    assert!(player.error.is_none());
    player.finished(&retried, Err(anyhow::anyhow!("player failure")));
    assert!(player.active.is_none());
    assert!(player.error.as_deref().unwrap().contains("audio output"));
}
