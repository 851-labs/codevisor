use super::*;
use crate::{
    action::{Action, Delivery},
    question::response,
};
use serde_json::{Value, json};

fn approval(mode: Option<&str>) -> Detail {
    let mut state = json!({
        "session":{"id":"chat","harnessId":"codex","pendingPlanApproval":true},
        "eventCursor":32,"promptQueue":[],
        "items":[{"id":"48687667-8531-47b1-b09e-531f2ecb6cc8","role":"assistant"}]
    });
    if let Some(id) = mode {
        state["stateUpdates"] = json!([{"sessionUpdate":"current_mode_update","currentModeId":id}]);
    }
    serde_json::from_value(state).unwrap()
}

fn modes(current: &str) -> Configuration {
    Configuration {
        modes: Some(
            serde_json::from_value(json!({
                "currentModeId":current,"availableModes":[
                    {"id":"read","name":"Read only","canonicalId":"readOnly"},
                    {"id":"plan","name":"Plan","canonicalId":"plan"},
                    {"id":"work","name":"Build","canonicalId":"fullAccess"}
                ]
            }))
            .unwrap(),
        ),
        ..Default::default()
    }
}

fn prepare(
    draft: &Draft,
    detail: &Detail,
    config: &Configuration,
    cancel: bool,
) -> Result<Response> {
    let approval = PlanApproval::current("chat", detail, std::iter::empty())?;
    let answers = if cancel { None } else { draft.answers() };
    let Action::Plan { exit, follow_up } = response(&draft.request, answers, config.plan()) else {
        panic!("expected a post-turn plan");
    };
    Response::prepare(approval, draft, detail, config, exit, follow_up)
}

fn saved(draft: &Draft, detail: &Detail, config: &Configuration) -> Value {
    let Response::Send(prompt) = prepare(draft, detail, config, false).unwrap() else {
        panic!("expected a follow-up");
    };
    assert_eq!(prompt.delivery, Delivery::Steer);
    assert!(prompt.attachments.is_empty());
    serde_json::to_value(prompt.plan.unwrap()).unwrap()
}

#[test]
fn the_selected_answer_controls_the_saved_mode_change_even_for_identical_prompt_text() {
    let detail = approval(Some("plan"));
    let config = modes("plan");
    let mut draft = Draft::new(Request::plan());
    draft.choose(1, false);
    draft.set_text("  Implement the plan.  ".into());
    let Response::Send(note) = prepare(&draft, &detail, &config, false).unwrap() else {
        panic!("expected a note");
    };
    assert_eq!(note.text, "Implement the plan.");
    assert!(serde_json::to_value(note.plan.unwrap()).unwrap()["exit"].is_null());

    draft.set_text("  Keep the API.  ".into());
    draft.choose(0, false);
    let Response::Send(implementation) = prepare(&draft, &detail, &config, false).unwrap() else {
        panic!("expected an implementation");
    };
    assert_eq!(implementation.text, "Implement the plan.\n\nKeep the API.");
    let saved = serde_json::to_value(implementation.plan.unwrap()).unwrap();
    assert_eq!(saved["exit"]["target"], json!({"mode":"work"}));
}

#[test]
fn a_capability_default_cannot_leave_codex_planning_when_live_mode_is_missing() {
    let mut draft = Draft::new(Request::plan());
    draft.choose(0, false);
    let config = modes("read");
    assert_eq!(
        saved(&draft, &approval(None), &config)["exit"]["target"],
        json!({"mode":"work"})
    );
    assert!(saved(&draft, &approval(Some("read")), &config)["exit"].is_null());
    assert!(prepare(&draft, &approval(None), &Configuration::default(), false).is_err());
}

#[test]
fn dismissal_and_blank_feedback_carry_no_prompt_or_mode_change() {
    let detail = approval(Some("plan"));
    let config = modes("plan");
    let mut draft = Draft::new(Request::plan());
    draft.choose(1, false);
    draft.set_text("  ".into());
    assert!(matches!(
        prepare(&draft, &detail, &config, false),
        Ok(Response::Dismiss(_))
    ));
    draft.choose(0, false);
    assert!(matches!(
        prepare(&draft, &detail, &config, true),
        Ok(Response::Dismiss(_))
    ));
}
