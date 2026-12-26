use super::{Drafts, SessionApi, SessionKey};
use crate::question::{Draft, Request};
use desktop_core::Client;
use serde_json::json;

fn client() -> Client {
    Client::new("https://example.invalid", None).unwrap()
}

fn key(client: &Client, chat: &str) -> SessionKey {
    SessionKey::new(&SessionApi::new(client.clone(), chat))
}

fn request() -> Request {
    serde_json::from_value(json!({
        "questionId": "options", "questions": [
            {"id":"color", "options":[{"label":"Red"}, {"label":"Blue"}]},
            {"id":"shape", "allowsOther": true, "options":[{"label":"Circle"}]},
            {"id":"size", "options":[{"label":"Small"}]}
        ]
    }))
    .unwrap()
}

fn filled(request: Request) -> Draft {
    let mut draft = Draft::new(request);
    draft.choose(1, false);
    draft.navigate(true);
    draft.choose(1, false);
    draft.set_text("Pentagon".into());
    draft
}

#[test]
fn progress_is_remembered_only_on_the_original_connection_and_chat() {
    let mut memory = Drafts::default();
    let a = client();
    let first = memory.open(key(&a, "chat"));
    assert!(!first.progress_expanded());
    first.toggle_progress();
    let reopened = memory.open(key(&a, "chat"));
    assert!(reopened.progress_expanded());
    assert!(!memory.open(key(&client(), "chat")).progress_expanded());
    assert!(!memory.open(key(&a, "another")).progress_expanded());
    reopened.toggle_progress();
    assert!(!first.progress_expanded());
}

#[test]
fn an_unfinished_question_returns_with_its_page_and_other_answer() {
    let mut memory = Drafts::default();
    let a = client();
    memory
        .open(key(&a, "chat"))
        .save_question(filled(request()));
    let mut draft = Draft::new(request());
    memory
        .open(key(&client(), "chat"))
        .resume_question(&mut draft);
    memory.open(key(&a, "another")).resume_question(&mut draft);
    assert_eq!(draft.page, 0);
    let reopened = memory.open(key(&a, "chat"));
    reopened.resume_question(&mut draft);
    assert_eq!(draft.page, 1);
    assert_eq!(draft.highlight, 1);
    assert!(draft.other());
    assert_eq!(draft.text(), "Pentagon");
    draft.navigate(false);
    assert!(draft.selected(1));
    let mut next = Draft::new(request());
    reopened.resume_question(&mut next);
    assert!(!next.selected(1));
}

#[test]
fn different_requests_discard_old_local_answers() {
    let mut memory = Drafts::default();
    let session = memory.open(key(&client(), "chat"));
    let mut renamed = request();
    renamed.question_id = "another".into();
    let mut changed = request();
    changed.questions[1].question = "New field".into();
    let mut approval = request();
    approval.approval = true;
    for other in [renamed, changed, approval] {
        session.save_question(filled(request()));
        for next in [other, request()] {
            let mut fresh = Draft::new(next);
            session.resume_question(&mut fresh);
            assert!(!fresh.selected(1));
            assert_eq!(fresh.page, 0);
        }
    }
}

#[test]
fn secrets_setup_and_permission_requests_do_not_survive_close() {
    let mut memory = Drafts::default();
    let session = memory.open(key(&client(), "chat"));
    let mut secret = request();
    secret.questions[1].is_secret = true;
    let mut setup = request();
    setup.questions[1].presentation = Some("computerUsePermissions".into());
    let mut approval = request();
    approval.questions[1].is_approval = true;
    let mut plan = request();
    plan.approval = true;
    for excluded in [secret, setup, approval, plan] {
        for loading in [false, true] {
            let draft = filled(excluded.clone());
            if loading {
                session.suspend_question(&mut Some(draft), crate::BotState::Loading, None);
            } else {
                session.save_question(draft);
            }
            let mut blank = Draft::new(excluded.clone());
            session.resume_question(&mut blank);
            assert_eq!(blank.page, 0);
            assert!(!blank.selected(1));
        }
    }
}

#[test]
fn stale_panes_cannot_restore_answers_or_expand_progress_after_retirement() {
    let mut memory = Drafts::default();
    let k = key(&client(), "chat");
    for retired in [Some(k.connection()), None] {
        let session = memory.open(k.clone());
        session.toggle_progress();
        session.save_question(filled(request()));
        memory.retire(retired);
        let reopened = memory.open(k.clone());
        session.save_question(filled(request()));
        session.toggle_progress();
        assert!(!reopened.progress_expanded());
        let mut blank = Draft::new(request());
        reopened.resume_question(&mut blank);
        assert_eq!(blank.page, 0);
    }
}

#[test]
fn untouched_forms_do_not_evict_edits_and_old_answers_are_bounded() {
    let mut memory = Drafts::default();
    let client = client();
    let session = |i: usize| key(&client, &i.to_string());
    for i in 0..=super::SAVED_QUESTIONS {
        memory.open(session(i)).save_question(filled(request()));
    }
    memory
        .open(session(1000))
        .save_question(Draft::new(request()));
    for i in 0..=super::SAVED_QUESTIONS {
        let mut blank = Draft::new(request());
        memory.open(session(i)).resume_question(&mut blank);
        assert_eq!(blank.page, usize::from(i > 0));
    }
}

#[test]
fn unavailable_bot_preserves_unsubmitted_pages_through_repeated_updates() {
    let mut memory = Drafts::default();
    let session = memory.open(key(&client(), "chat"));
    let mut draft = Some(filled(request()));
    assert!(session.suspend_question(&mut draft, crate::BotState::Loading, None));
    assert!(draft.is_none());
    assert!(!session.suspend_question(&mut draft, crate::BotState::Loading, None));
    let mut fresh = Draft::new(request());
    session.resume_question(&mut fresh);
    assert_eq!(fresh.page, 1);
    assert_eq!(fresh.text(), "Pentagon");
    fresh.navigate(false);
    assert!(fresh.selected(1));
}

#[test]
fn archiving_after_a_disconnect_revokes_the_retained_answer() {
    let mut memory = Drafts::default();
    let session = memory.open(key(&client(), "chat"));
    session.save_question(filled(request()));
    session.suspend_question(&mut None, crate::BotState::Archived, None);
    let mut fresh = Draft::new(request());
    session.resume_question(&mut fresh);
    assert_eq!(fresh.page, 0);
    assert!(!fresh.selected(1));
}

#[test]
fn unavailability_does_not_reoffer_an_answer_already_being_sent() {
    let mut memory = Drafts::default();
    let session = memory.open(key(&client(), "chat"));
    let mut draft = Some(filled(request()));
    session.suspend_question(
        &mut draft,
        crate::BotState::Loading,
        Some(crate::submission::Busy::Answer),
    );
    let mut fresh = Draft::new(request());
    session.resume_question(&mut fresh);
    assert!(draft.is_none());
    assert_eq!(fresh.page, 0);
    assert!(!fresh.selected(1));
}
