use super::Target;
use crate::{
    model::History,
    rows::{self, Disclosure, Kind, Line},
    tests::{assistant, page},
};
use serde_json::{Value, json};
use std::sync::Arc;

fn stopped(kind: &str) -> Value {
    let mut item = assistant("turn", 1);
    item["sessionId"] = "CHAT".into();
    item["isGenerating"] = false.into();
    item["stopKind"] = kind.into();
    item["stopDetail"] = "Sign in to continue".into();
    item
}

fn install(history: &mut History, items: Vec<Value>, cursor: u64) {
    history.snapshot_at(
        page(items, cursor, None),
        "2026-01-01T00:00:00Z".parse().unwrap(),
    );
}

#[test]
fn only_structured_account_failures_offer_actions_on_the_projected_chat_and_bot_error() {
    for kind in [
        "authRequired",
        "usageLimit",
        "forbidden",
        "harnessFailed",
        "unknown",
    ] {
        let mut history = History::default();
        install(&mut history, vec![stopped(kind)], 1);
        let target = history.account_target("chat");
        let owner = match (kind, target) {
            ("authRequired", Some(Target::SignIn(owner))) => owner,
            ("usageLimit" | "forbidden", Some(Target::SwitchAccount(owner))) => owner,
            ("harnessFailed" | "unknown", None) => continue,
            _ => panic!("Unexpected account action for {kind}"),
        };
        let disclosure = Disclosure::default();
        for lines in [
            rows::timeline(&history, &disclosure),
            rows::bot_timeline(&History::default(), &history, &disclosure, true),
        ] {
            let error = lines
                .iter()
                .filter_map(Line::message)
                .find(|row| row.kind == Kind::Error)
                .unwrap();
            assert!(Arc::ptr_eq(&error.turn, &owner));
        }
    }
}

#[test]
fn stale_turns_and_foreign_or_incomplete_history_cannot_open_accounts() {
    let mut history = History::default();
    install(&mut history, vec![stopped("authRequired")], 1);
    let original = history.account_target("chat").unwrap();
    assert!(history.account_target("other").is_none());
    let mut replacement = stopped("authRequired");
    replacement["stopDetail"] = "Reauthenticate".into();
    install(&mut history, vec![replacement], 2);
    assert!(!original.same(&history.account_target("chat").unwrap()));

    let mut next = stopped("forbidden");
    next["id"] = "next".into();
    next["sequence"] = 2.into();
    next["isGenerating"] = true.into();
    install(&mut history, vec![stopped("authRequired"), next], 3);
    assert!(history.account_target("chat").is_none());

    let mut partial = page(vec![stopped("authRequired")], 4, None);
    partial.has_newer = true;
    history.snapshot_at(partial, "2026-01-01T00:00:00Z".parse().unwrap());
    assert!(history.account_target("chat").is_none());
}

#[test]
fn live_sign_in_is_standalone_until_the_matching_error_arrives_and_expires_with_its_turn() {
    let mut history = History::default();
    let mut active = stopped("harnessFailed");
    active["isGenerating"] = true.into();
    active["stopDetail"] = Value::Null;
    install(&mut history, vec![active], 1);
    assert!(history.apply_account_event(
        "session.authRequired",
        &json!({"detail":"Sign in to continue"})
    ));
    let banner = history.account_target("chat").unwrap();
    assert!(
        matches!(&banner, Target::Banner(message) if message.as_ref() == "Sign in to continue")
    );
    history.apply_account_event("session.error", &json!({"message":"Sign in to continue"}));
    install(&mut history, vec![stopped("harnessFailed")], 3);
    let current = history.account_target("chat").unwrap();
    assert!(!banner.same(&current));
    assert!(matches!(current, Target::SignIn(_)));

    let mut later = stopped("harnessFailed");
    later["id"] = "later".into();
    install(&mut history, vec![later], 4);
    assert!(history.account_target("chat").is_none());
}

#[test]
fn a_late_session_error_cannot_attach_sign_in_to_another_turn() {
    let mut history = History::default();
    install(&mut history, vec![stopped("harnessFailed")], 1);
    let mut error =
        json!({"chatItemId":"older","stopKind":"authRequired","message":"Sign in to continue"});
    history.apply_account_event("session.error", &error);
    assert!(history.account_target("chat").is_none());
    error["chatItemId"] = "turn".into();
    history.apply_account_event("session.error", &error);
    assert!(matches!(
        history.account_target("chat"),
        Some(Target::SignIn(_))
    ));
}

#[test]
fn standalone_authentication_clears_on_a_new_prompt_or_an_unrelated_failure() {
    for (kind, payload) in [
        ("session.output", json!({"role":"user","startsTurn":true})),
        ("session.updated", json!({"turnState":"started"})),
        ("session.error", json!({"message":"Server unavailable"})),
    ] {
        let mut history = History::default();
        history.apply_account_event("session.authRequired", &json!({}));
        assert!(matches!(
            history.account_target("chat"),
            Some(Target::Banner(_))
        ));
        history.apply_account_event(kind, &payload);
        assert!(history.account_target("chat").is_none());
    }
}

#[test]
fn usage_limit_takes_precedence_over_matching_authentication_and_pauses_switching_while_resuming() {
    let mut history = History::default();
    let snapshot =
        json!({"items":[stopped("usageLimit")],"eventCursor":1,"autoResume":{"state":"resuming"}});
    history.snapshot_at(
        serde_json::from_value(snapshot).unwrap(),
        "2026-01-01T00:00:00Z".parse().unwrap(),
    );
    history.apply_account_event(
        "session.authRequired",
        &json!({"detail":"Sign in to continue"}),
    );
    assert!(history.account_target("chat").is_none());
    for state in ["scheduled", "failed", "cleared"] {
        history.apply_account_event("session.autoResume.updated", &json!({"state":state}));
        assert!(matches!(
            history.account_target("chat"),
            Some(Target::SwitchAccount(_))
        ));
        history.apply_account_event("session.autoResume.updated", &json!({"state":"resuming"}));
        assert!(history.account_target("chat").is_none());
    }
}

#[test]
fn structured_usage_limits_render_without_provider_text_and_follow_live_state() {
    let mut item = stopped("usageLimit");
    item.as_object_mut().unwrap().remove("stopDetail");
    let mut history = History::default();
    install(&mut history, vec![item], 1);
    let disclosure = Disclosure::default();
    for lines in [
        rows::timeline(&history, &disclosure),
        rows::bot_timeline(&History::default(), &history, &disclosure, true),
    ] {
        assert_eq!(
            lines
                .iter()
                .filter_map(Line::message)
                .filter(|row| row.kind == Kind::Error)
                .count(),
            1
        );
    }
    let event = "session.autoResume.updated";
    let scheduled = json!({"state":"scheduled","resumesAt":"2027-01-02T14:28:00Z"});
    assert!(history.apply_account_event(event, &scheduled));
    assert!(!history.apply_account_event(event, &scheduled));
    assert!(history.recovery.auto_resume.as_ref().unwrap().scheduled());
    assert!(history.apply_account_event(event, &json!({"state":"resuming"})));
    assert!(!history.apply_account_event(event, &json!({"state":"unknown"})));
    assert!(history.account_target("CHAT").is_none());
    assert!(history.apply_account_event(event, &json!({"state":"failed"})));
    assert!(!history.recovery.auto_resume.as_ref().unwrap().scheduled());
    assert!(matches!(
        history.account_target("CHAT"),
        Some(Target::SwitchAccount(_))
    ));
    assert!(history.apply_account_event(event, &json!({"state":"cleared"})));
    assert!(history.recovery.auto_resume.is_none());
}
