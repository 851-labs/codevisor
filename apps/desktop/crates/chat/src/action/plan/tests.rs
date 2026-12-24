use super::*;
use serde_json::json;
use std::{cell::RefCell, collections::VecDeque};

const TURN: &str = "117935b7-5e53-4838-9204-7c06d64bc052";
const NEXT_TURN: &str = "8a178e80-eeb1-4eca-bd78-c7f4a9fbd546";

#[derive(Debug, PartialEq, Eq)]
enum Write {
    Clear,
    Leave(Pick, Uuid),
    Send(Value),
}

#[derive(Default)]
struct Session {
    reads: RefCell<VecDeque<Value>>,
    writes: RefCell<Vec<Write>>,
    lose_clear: bool,
    lose_mode: bool,
    lose_prompt: bool,
}

impl Session {
    fn new(reads: impl IntoIterator<Item = Value>) -> Self {
        Self {
            reads: RefCell::new(reads.into_iter().collect()),
            ..Self::default()
        }
    }

    async fn send(&self, prompt: &Prompt) -> Result<Receipt> {
        prompt.plan.as_ref().unwrap().deliver(self, prompt).await
    }
}

impl PlanSession for Session {
    async fn read(&self) -> Result<Detail> {
        let response = self
            .reads
            .borrow_mut()
            .pop_front()
            .expect("unexpected read");
        ensure!(!response.is_null(), "offline");
        Ok(serde_json::from_value(response).unwrap())
    }

    async fn clear(&self) -> Result<()> {
        self.writes.borrow_mut().push(Write::Clear);
        ensure!(!self.lose_clear, "lost clear receipt");
        Ok(())
    }

    async fn leave(&self, exit: &Exit) -> Result<()> {
        self.writes
            .borrow_mut()
            .push(Write::Leave(exit.target.clone(), exit.client_action_id));
        ensure!(!self.lose_mode, "lost mode receipt");
        Ok(())
    }

    async fn post(&self, prompt: &Prompt) -> Result<Receipt> {
        self.writes
            .borrow_mut()
            .push(Write::Send(serde_json::to_value(prompt)?));
        ensure!(!self.lose_prompt, "lost prompt receipt");
        Ok(serde_json::from_value(
            json!({"accepted":true,"sessionId":"chat"}),
        )?)
    }
}

fn snapshot(cursor: u64, pending: bool, mode: Option<&str>) -> Value {
    let mut detail = json!({
        "eventCursor":cursor, "session":{"id":"chat","harnessId":"codex"},
        "pendingPlanApproval":pending, "promptQueue":[],
        "items":[{"id":TURN,"role":"assistant","sequence":4}]
    });
    if let Some(id) = mode {
        detail["stateUpdates"] =
            json!([{"sessionUpdate":"current_mode_update","currentModeId":id}]);
    }
    detail
}

fn current(value: Value) -> PlanApproval {
    let detail = serde_json::from_value(value).unwrap();
    PlanApproval::current("chat", &detail, std::iter::empty()).unwrap()
}

fn implement() -> Prompt {
    current(snapshot(10, true, None)).prompt(
        "Implement the plan.\n\nKeep the existing API.".into(),
        Some(("plan".into(), Pick::Mode("build".into()))),
    )
}

fn restored(prompt: &Prompt) -> Prompt {
    let saved = serde_json::to_vec(&prompt.plan).unwrap();
    Prompt {
        plan: serde_json::from_slice(&saved).unwrap(),
        ..prompt.clone()
    }
}

#[tokio::test]
async fn lost_delete_receipt_sends_the_note_only_after_confirming_the_same_turn_is_clear() {
    let active = snapshot(10, true, Some("plan"));
    let prompt = current(active.clone()).prompt("Keep the existing API.".into(), None);
    let mut session = Session::new([active, snapshot(11, false, Some("plan"))]);
    session.lose_clear = true;
    session.send(&prompt).await.unwrap();
    assert_eq!(
        *session.writes.borrow(),
        [
            Write::Clear,
            Write::Send(json!({
                "messageId":prompt.message_id,"clientActionId":prompt.client_action_id,
                "text":"Keep the existing API.","delivery":"steer"
            }))
        ]
    );
}

#[tokio::test]
async fn implementation_waits_for_the_mode_and_retry_does_not_repeat_confirmed_changes() {
    let prompt = implement();
    let built = snapshot(14, false, Some("build"));
    let mut session = Session::new([
        snapshot(11, true, Some("plan")),
        snapshot(12, false, Some("plan")),
        built.clone(),
    ]);
    session.lose_clear = true;
    session.lose_mode = true;
    session.lose_prompt = true;
    assert!(session.send(&prompt).await.is_err());
    let writes = session.writes.into_inner();
    let [
        Write::Clear,
        Write::Leave(Pick::Mode(target), id),
        Write::Send(body),
    ] = writes.as_slice()
    else {
        panic!("unexpected delivery order: {writes:?}");
    };
    assert_eq!(target, "build");
    assert_ne!(*id, prompt.client_action_id);
    assert_eq!(
        body["text"],
        "Implement the plan.\n\nKeep the existing API."
    );
    let retry = Session::new([built]);
    retry.send(&restored(&prompt)).await.unwrap();
    assert_eq!(*retry.writes.borrow(), [Write::Send(body.clone())]);
}

#[tokio::test]
async fn a_restart_reuses_the_mode_action_when_codex_omits_the_current_mode_update() {
    let prompt = implement();
    let cleared = snapshot(12, false, None);
    let mut session = Session::new([snapshot(10, true, None), cleared.clone(), Value::Null]);
    session.lose_mode = true;
    assert!(session.send(&prompt).await.is_err());
    let mode_id = match session.writes.borrow().as_slice() {
        [Write::Clear, Write::Leave(_, id)] => *id,
        other => panic!("unexpected writes: {other:?}"),
    };
    let retry = Session::new([cleared, snapshot(13, false, None)]);
    retry.send(&restored(&prompt)).await.unwrap();
    assert!(matches!(retry.writes.borrow().as_slice(),
        [Write::Leave(Pick::Mode(mode), id), Write::Send(body)]
            if *id == mode_id && mode == "build" && body["messageId"] == prompt.message_id
    ));
}

#[tokio::test]
async fn unconfirmed_cleanup_never_switches_modes_or_posts_and_can_be_retried() {
    let prompt = implement();
    for after in [Value::Null, snapshot(11, true, None)] {
        let mut session = Session::new([snapshot(10, true, None), after]);
        session.lose_clear = true;
        assert!(session.send(&prompt).await.is_err());
        assert_eq!(*session.writes.borrow(), [Write::Clear]);
    }
    let retry = Session::new([
        snapshot(12, true, None),
        snapshot(13, false, None),
        snapshot(14, false, Some("build")),
    ]);
    retry.send(&restored(&prompt)).await.unwrap();
    assert!(matches!(
        retry.writes.borrow().as_slice(),
        [Write::Clear, Write::Leave(_, _), Write::Send(_)]
    ));
}

#[tokio::test]
async fn replacement_plans_and_new_questions_stop_delivery_at_each_boundary() {
    let prompt = implement();
    let mut newer = snapshot(18, true, Some("plan"));
    newer["items"][0]["id"] = json!(NEXT_TURN);
    let mut question = snapshot(18, false, None);
    question["pendingQuestion"] = json!({"questionId":"new","questions":[{"id":"q","options":[]}]});
    for replacement in [newer, question] {
        let before = Session::new([replacement.clone()]);
        assert!(before.send(&restored(&prompt)).await.is_err());
        assert!(before.writes.borrow().is_empty());

        let after_clear = Session::new([snapshot(10, true, None), replacement.clone()]);
        assert!(after_clear.send(&prompt).await.is_err());
        assert_eq!(*after_clear.writes.borrow(), [Write::Clear]);

        let after_exit = Session::new([snapshot(11, false, None), replacement]);
        assert!(after_exit.send(&restored(&prompt)).await.is_err());
        assert!(matches!(
            after_exit.writes.borrow().as_slice(),
            [Write::Leave(_, _)]
        ));
    }
}

#[tokio::test]
async fn a_different_mode_or_an_unapplied_change_never_runs_the_implementation() {
    let prompt = implement();
    let different = Session::new([snapshot(10, true, Some("read-only"))]);
    assert!(different.send(&prompt).await.is_err());
    assert!(different.writes.borrow().is_empty());
    for after in [
        snapshot(13, false, Some("plan")),
        snapshot(13, false, Some("read-only")),
        snapshot(13, true, None),
    ] {
        let session = Session::new([snapshot(11, false, Some("plan")), after]);
        assert!(session.send(&restored(&prompt)).await.is_err());
        assert!(matches!(
            session.writes.borrow().as_slice(),
            [Write::Leave(_, _)]
        ));
    }
}

#[tokio::test]
async fn the_config_mode_must_still_offer_the_saved_exit_and_confirm_the_change() {
    let mode = |value: &str| {
        let mut state = snapshot(11, false, None);
        state["stateUpdates"] = json!([{
            "sessionUpdate":"config_option_update", "configOptions":[{
                "id":"policy","name":"Mode","category":"mode","currentValue":value,
                "options":[{"name":"Plan","value":"think"},{"name":"Build","value":"work"}]
            }]
        }]);
        state
    };
    let target = Pick::Config {
        id: "policy".into(),
        value: "work".into(),
    };
    let prompt = current(snapshot(10, true, None)).prompt(
        "Implement the plan.".into(),
        Some(("think".into(), target.clone())),
    );
    let mut changed = mode("think");
    changed["stateUpdates"][0]["configOptions"][0]["options"]
        .as_array_mut()
        .unwrap()
        .pop();
    let unavailable = Session::new([changed]);
    assert!(unavailable.send(&prompt).await.is_err());
    assert!(unavailable.writes.borrow().is_empty());
    let session = Session::new([mode("think"), mode("work")]);
    session.send(&restored(&prompt)).await.unwrap();
    assert!(
        matches!(session.writes.borrow().as_slice(), [Write::Leave(pick, _), Write::Send(_)] if *pick == target)
    );
}

#[tokio::test]
async fn stale_or_already_queued_responses_cannot_mutate_the_chat_on_restore() {
    let prompt = implement();
    let base = snapshot(10, true, None);
    let mut queued = base.clone();
    queued["promptQueue"] = json!([{"id":prompt.message_id.to_uppercase(),"text":"edited"}]);
    let mut other = base.clone();
    other["session"]["id"] = json!("another");
    let mut switched = base.clone();
    switched["session"]["harnessId"] = json!("another");
    let mut running = base.clone();
    running["items"][0]["isGenerating"] = json!(true);
    for state in [queued, other, switched, running, snapshot(9, false, None)] {
        let session = Session::new([state]);
        assert!(session.send(&restored(&prompt)).await.is_err());
        assert!(session.writes.borrow().is_empty());
    }
    let mut wrong = restored(&prompt);
    wrong.message_id = NEXT_TURN.into();
    assert!(Session::default().send(&wrong).await.is_err());
    wrong = restored(&prompt);
    wrong.client_action_id = Uuid::parse_str(NEXT_TURN).unwrap();
    assert!(Session::default().send(&wrong).await.is_err());
}

#[test]
fn a_second_submission_for_one_turn_is_blocked_across_refreshes_but_not_for_the_next_plan() {
    let first = implement();
    let updated = snapshot(18, true, None);
    let repeated = current(updated.clone()).prompt("Use a different API.".into(), None);
    assert_eq!(first.message_id, repeated.message_id);
    assert_eq!(first.client_action_id, repeated.client_action_id);
    let existing = first.message_id.to_uppercase();
    let capture = |value| {
        let detail = serde_json::from_value(value).unwrap();
        PlanApproval::current("chat", &detail, [existing.as_str()].into_iter())
    };
    assert!(capture(updated.clone()).is_err());
    let mut next = updated;
    next["items"][0]["id"] = json!(NEXT_TURN);
    let new = capture(next).unwrap().prompt(first.text.clone(), None);
    assert_ne!(new.message_id, first.message_id);
    assert_ne!(new.client_action_id, first.client_action_id);
}
