use super::*;

fn allow(id: &str) -> Choice {
    Choice::Folder {
        id: id.into(),
        access: Access::Allow,
    }
}

#[test]
fn an_older_login_response_keeps_folders_that_arrived_during_sign_in() {
    let offer = status(json!({"state":"done","harnesses":[], "claudeCodeLogin":{}}));
    let mut setup = Setup::new(&local(), "Test", offer, Step::Running).questions_only();
    let sign_in = setup
        .answer(Choice::ClaudeCode(LoginChoice::SignIn), 1)
        .unwrap();
    setup.update(asking(&["late"]));
    assert!(matches!(setup.question(), Some(Question::ClaudeCode(_))));
    assert!(setup.answer(allow("late"), 2).is_none());
    let cleared = status(json!({"state": "done"}));
    assert_eq!(
        setup.finish(&sign_in, Ok(cleared.clone())),
        Completion::SignIn
    );
    assert!(!setup.finished_questions());
    assert!(setup.finish_sign_in(Step::Done));
    assert_eq!(setup.models, Step::Done);
    assert!(matches!(setup.question(), Some(Question::Folder(folder)) if folder.id == "late"));
    let decline = setup
        .answer(setup.question().unwrap().decline(), 3)
        .unwrap();
    setup.finish(&decline, Ok(cleared));
    assert!(setup.finished_questions());
}

#[test]
fn a_late_login_survives_a_folder_reply_and_an_unanswered_offer_can_return() {
    let mut initial = asking(&["one"]);
    initial.claude_code_login = None;
    let mut setup = Setup::new(&local(), "Test", initial, Step::Done);
    let answer = setup.answer(allow("one"), 0).unwrap();
    setup.update(asking(&["one"]));
    setup.finish(&answer, Ok(status(json!({"state":"done"}))));
    assert!(matches!(setup.question(), Some(Question::ClaudeCode(_))));
    setup.update(status(json!({"state":"done"})));
    setup.update(asking(&[]));
    assert!(matches!(setup.question(), Some(Question::ClaudeCode(_))));
}

#[test]
fn failed_folder_retries_are_explicit_and_local_skip_does_not_block_later_questions() {
    let initial = asking(&["a", "b"]);
    let mut setup = Setup::new(&local(), "Test", initial.clone(), Step::Done);
    assert!(!setup.skip_failed_folder());
    let first = setup.answer(allow("a"), 1).unwrap();
    setup.finish(&first, Err("Couldn’t save".into()));
    setup.update(asking(&["b", "a", "c"]));
    assert_eq!(setup.position(), (1, 3));
    let second = setup.answer(allow("a"), 2).unwrap();
    assert_eq!(setup.finish(&first, Ok(asking(&["b"]))), Completion::Stale);
    assert!(!setup.skip_failed_folder());
    setup.finish(&second, Err("Still offline".into()));
    assert!(setup.skip_failed_folder());
    setup.update(initial);
    assert!(!setup.busy());
    assert_eq!(setup.position(), (2, 2));
    assert!(matches!(setup.question(), Some(Question::Folder(folder)) if folder.id == "b"));
    assert!(setup.answer(allow("a"), 3).is_none());
}

#[test]
fn conflicting_or_unreadable_targets_only_accept_a_decline() {
    let candidate = |path: &str| {
        json!({
            "id":"same","name":"Work","path":path,"projects":["Project"]
        })
    };
    for folders in [
        vec![json!({"id":"same","name":"Work","projects":["Project"]})],
        vec![candidate(" ")],
        vec![candidate("/example/\u{202e}work")],
        vec![candidate("/example/a"), candidate("/example/b")],
    ] {
        let question = status(json!({"state":"done","folders":folders}));
        let mut setup = Setup::new(&local(), "Test", question, Step::Done);
        assert_eq!(setup.position(), (1, 1));
        assert!(setup.answer(allow("same"), 1).is_none());
        let mut screen = Screen::from(setup);
        assert!(screen.default_action().is_none());
        let Some(OnboardingEvent::Answer(answer)) = screen.escape_action(2) else {
            panic!("missing decline");
        };
        assert!(
            matches!(answer.choice(), Choice::Folder { id, access: Access::Decline } if id == "same")
        );
        assert!(screen.escape_action(3).is_none());
    }
}

#[test]
fn a_reused_folder_id_cannot_apply_an_old_answer_to_a_new_path() {
    let mut initial = asking(&["a"]);
    let mut setup = Setup::new(&local(), "Test", initial.clone(), Step::Done);
    let submitted = setup.answer(allow("a"), 1).unwrap();
    initial.folders[0].path = "/example/replacement".into();
    assert!(setup.update(initial));
    assert_eq!(setup.finish(&submitted, Ok(asking(&[]))), Completion::Stale);
    assert!(
        matches!(setup.question(), Some(Question::Folder(folder)) if folder.path == "/example/replacement")
    );
    assert!(!setup.busy());
    assert!(Screen::from(setup).default_action().is_none());
}

#[test]
fn delayed_folder_acknowledgement_offers_recovery_without_submitting_twice() {
    let mut initial = asking(&["a", "a", "b"]);
    let mut setup = Setup::new(&local(), "Test", initial.clone(), Step::Done);
    assert_eq!(setup.position(), (1, 2));
    let answer = setup.answer(allow("a"), 1).unwrap();
    setup.finish(&answer, Ok(initial.clone()));
    setup.advance(Duration::from_secs(3), false);
    initial.folders[0].projects.push("Another".into());
    setup.update(initial);
    assert!(setup.busy());
    assert_eq!(
        setup.advance(Duration::from_secs(17), false),
        Some(Duration::from_secs(1))
    );
    setup.advance(Duration::from_secs(18), false);
    assert_eq!(setup.phase(), Phase::FolderDelayed);
    assert!(setup.answer(allow("a"), 2).is_none());
    setup.update(asking(&["b"]));
    setup.advance(Duration::from_secs(19), false);
    assert_eq!(setup.phase(), Phase::Paused);
    assert_eq!(setup.position(), (2, 2));
    assert!(!setup.busy());
}
