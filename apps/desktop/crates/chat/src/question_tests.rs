use crate::{
    config::Pick,
    question::{Draft, Request, option_title, response},
};
use serde_json::json;

#[test]
fn recommended_display_never_changes_the_label_in_the_wire_answer() {
    let label = "🦀 Rust (Recommended)";
    assert_eq!(option_title(label), ("🦀 Rust".into(), true));
    assert_eq!(
        option_title("(recommended)"),
        ("(recommended)".into(), false)
    );
    let mut draft = Draft::new(
        serde_json::from_value(json!({
            "questionId":"req","questions":[{"id":"language","options":[{"label":label}]}]
        }))
        .unwrap(),
    );
    draft.choose(0, false);
    assert_eq!(
        serde_json::to_value(draft.answers()).unwrap(),
        json!({"language":{"answers":[label]}})
    );
}

#[test]
fn free_text_and_passwords_stay_on_their_own_question_pages() {
    let mut draft = Draft::new(
        serde_json::from_value(json!({
            "questionId":"req","questions":[
                {"id":"first","allowsOther":true,"options":[]},
                {"id":"second","allowsOther":true,"isSecret":true,"options":[]}
            ]
        }))
        .unwrap(),
    );
    assert!(draft.type_answer("a"));
    draft.navigate(true);
    assert_eq!(draft.text(), "");
    assert!(draft.type_answer("1"));
    draft.set_text("123".into());
    draft.navigate(false);
    assert_eq!(draft.text(), "a");
    assert_eq!(
        serde_json::to_value(draft.answers()).unwrap(),
        json!({
            "first":{"answers":["a"]},"second":{"answers":["123"]}
        })
    );
    draft.navigate(true);
    draft.choose(0, true);
    assert_eq!(draft.text(), "");
    assert_eq!(
        serde_json::to_value(draft.answers()).unwrap(),
        json!({"first":{"answers":["a"]}})
    );
}

#[test]
fn in_turn_and_post_turn_plan_approvals_take_different_routes() {
    use crate::action::Action;
    let plan = || Some((true, Pick::Mode("build".into())));
    let mut draft = Draft::new(Request::plan());
    draft.choose(0, false);
    let answers = draft.answers();
    assert!(
        matches!(response(&draft.request, answers.clone(),plan()),Action::Plan{
        exit:Some(Pick::Mode(mode)), follow_up:Some(prompt)
    } if mode == "build" && prompt == "Implement the plan.")
    );
    let pending:Request = serde_json::from_value(json!({
        "questionId":"turn","questions":[{"id":"exit_plan_mode","options":[{"label":"Implement plan"}]}]
    })).unwrap();
    assert!(!pending.inline());
    assert!(
        matches!(response(&pending, answers.clone(),plan()), Action::Answer {
        id, answers:sent,exit:Some(Pick::Mode(mode))
    } if id=="turn" && sent==answers && mode=="build")
    );
    assert!(matches!(
        response(&pending, None, plan()),
        Action::Answer {
            exit: None,
            answers: None,
            ..
        }
    ));
    draft.choose(1, false);
    draft.set_text("more detail".into());
    assert!(
        matches!(response(&draft.request, draft.answers(),plan()),Action::Plan{
        exit:None, follow_up:Some(prompt)
    } if prompt=="more detail")
    );
    assert!(matches!(
        response(&draft.request, None, plan()),
        Action::Plan {
            exit: None,
            follow_up: None
        }
    ));
}

#[test]
fn question_refresh_preserves_answers_until_the_request_or_fields_change() {
    let mut pending = None;
    let request = |id: &str, message: &str, secret: bool| {
        Some(
            serde_json::from_value(json!({
                "questionId":id, "message":message, "questions":[
                    {"id":"entry","allowsOther":true,"isSecret":secret,"options":[]}
                ]
            }))
            .unwrap(),
        )
    };
    assert!(Draft::sync(&mut pending, request("first", "A", true)));
    pending.as_mut().unwrap().type_answer("123");
    assert!(!Draft::sync(&mut pending, request("first", "B", true)));
    assert_eq!(pending.as_ref().unwrap().text(), "123");
    assert!(Draft::sync(&mut pending, request("first", "B", false)));
    assert_eq!(pending.as_ref().unwrap().answers(), None);
    pending.as_mut().unwrap().type_answer("other");
    assert!(Draft::sync(&mut pending, request("second", "B", false)));
    assert_eq!(pending.as_ref().unwrap().answers(), None);
}

#[test]
fn switching_to_implementation_keeps_the_optional_plan_instructions() {
    let mut draft = Draft::new(Request::plan());
    draft.choose(1, true);
    draft.set_text("  Include the migration.  ".into());
    draft.choose(0, true);
    assert_eq!(
        crate::question::plan_prompt(&draft.answers().unwrap()).as_deref(),
        Some("Implement the plan.\n\nInclude the migration.")
    );
}

#[test]
fn appending_an_async_question_keeps_the_active_page_and_unsubmitted_answer() {
    let mut request: Request = serde_json::from_value(json!({
        "questionId":"tool:1","questions":[
            {"id":"a","question":"Which project?","allowsOther":true,"options":[]},
            {"id":"b","question":"Which branch?","allowsOther":true,"options":[]}
        ]
    }))
    .unwrap();
    let mut draft = Some(Draft::new(request.clone()));
    let active = draft.as_mut().unwrap();
    active.navigate(true);
    active.type_answer("staging");
    request.questions.push(
        serde_json::from_value(json!({
            "id":"c","question":"Which platform?","options":[{"label":"Desktop"}]
        }))
        .unwrap(),
    );
    Draft::sync(&mut draft, Some(request));
    let draft = draft.unwrap();
    assert_eq!(draft.current().id, "b");
    assert_eq!(draft.text(), "staging");
    assert!(!draft.last());
}

#[test]
fn auto_advance_only_moves_the_focused_page_after_a_single_selection() {
    let mut draft = Draft::new(
        serde_json::from_value(json!({
            "questionId":"choice", "questions":[
                {"id":"a","options":[{"label":"One"}],"allowsOther":true},
                {"id":"b","options":[{"label":"Two"}],"multiSelect":true},
                {"id":"c","options":[{"label":"Three"}]}
            ]
        }))
        .unwrap(),
    );
    assert!(!draft.choose(1, true));
    assert!(draft.choose(0, true));
    assert!(!draft.should_advance(0, false));
    assert!(draft.should_advance(0, true));
    draft.navigate(true);
    assert!(!draft.should_advance(0, true));
    assert!(!draft.choose(0, true));
    draft.navigate(true);
    assert!(!draft.choose(0, true));
}
