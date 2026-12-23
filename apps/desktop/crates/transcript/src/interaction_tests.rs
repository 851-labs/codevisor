use crate::{
    api::Page,
    model::History,
    rows::{Disclosure, timeline},
    tests::assistant,
};
use serde_json::{Value, json};

fn question() -> Value {
    json!({
        "sessionUpdate":"question", "questionId":"ask", "message":"Before continuing",
        "questions":[{"id":"storage","question":"Which database?", "allowsOther":true,
            "options":[{"label":"SQLite (Recommended)"}]}]
    })
}

fn snapshot(items: Vec<Value>, pending: Option<Value>, cursor: u64) -> Page {
    serde_json::from_value(json!({
        "items":items, "eventCursor":cursor, "pendingQuestion":pending
    }))
    .unwrap()
}

fn section(id: &str, sequence: u64, text: &str) -> Value {
    let mut item = assistant(id, sequence);
    item["isGenerating"] = false.into();
    item["text"] = text.into();
    item
}

fn ids(history: &History) -> Vec<String> {
    timeline(history, &Disclosure::default())
        .iter()
        .map(|line| line.id().to_owned())
        .collect()
}

#[test]
fn a_restored_question_follows_its_response_and_stays_before_the_continuation() {
    let mut history = History::default();
    let mut first = section("first", 1, "I can use either.");
    let resumed = section("next", 2, "Continuing");
    history.snapshot(snapshot(vec![first.clone()], Some(question()), 3));
    let mut expected = vec!["first:planning", "first:entry:", "question:ask"];
    assert_eq!(ids(&history), expected);

    first["interactions"] = json!([{"id":"ask","kind":"question","payload":question()}]);
    history.snapshot(snapshot(vec![first.clone()], Some(question()), 4));
    assert_eq!(ids(&history), expected);

    first["interactions"][0]["answer"] = json!({
        "outcome":"answered", "answers":{"storage":{"answers":["SQLite (Recommended)"]}}
    });
    history.snapshot(snapshot(vec![first.clone(), resumed.clone()], None, 5));
    expected.extend(["next:planning", "next:entry:"]);
    assert_eq!(ids(&history), expected);

    first["interactions"][0]["answer"] = json!({"outcome":"replied"});
    history.snapshot(snapshot(vec![first, resumed], None, 6));
    expected.remove(2);
    assert_eq!(ids(&history), expected);
}

#[test]
fn setup_and_plugin_requests_follow_the_answer_outside_collapsed_work() {
    let mut item = section("turn", 1, "Connect to continue");
    item["hasDetails"] = true.into();
    item["setupRequests"] = json!([
        {"questionId":"chrome","presentation":"browserExtensionWaiting","outcome":"autoResolved"},
        {"questionId":"mac","presentation":"computerUsePermissions","outcome":"cancelled"}
    ]);
    item["pluginSetups"] = json!([{
        "id":"setup","state":"pending","request":{
            "plugin":"notes","catalogId":"notes","name":"Notes","reason":"Read notes",
            "capabilities":{},"auth":"none","machine":{"id":"local","name":"Mac"}
        }
    }]);
    let mut history = History::default();
    history.snapshot(snapshot(vec![item], None, 3));
    assert_eq!(
        ids(&history),
        [
            "turn:planning",
            "turn:entry:",
            "question:chrome",
            "question:mac",
            "plugin:setup"
        ]
    );
}

#[test]
fn a_question_only_turn_is_visible_but_plan_approval_stays_in_the_composer() {
    let mut history = History::default();
    let item = section("turn", 1, "");
    history.snapshot(snapshot(vec![item.clone()], Some(question()), 3));
    assert_eq!(ids(&history), ["question:ask"]);
    let mut plan = question();
    plan["questions"][0]["id"] = "exit_plan_mode".into();
    history.snapshot(snapshot(vec![item], Some(plan), 4));
    assert!(ids(&history).is_empty());
}

fn summary_for(item: Value) -> crate::interaction::Summary {
    let mut history = History::default();
    history.snapshot(snapshot(vec![item], None, 50));
    timeline(&history, &Disclosure::default())
        .into_iter()
        .find_map(|line| {
            if let crate::Line::Interaction(card) = line
                && let crate::interaction::Content::Summary(summary) = &card.content
            {
                Some(summary.clone())
            } else {
                None
            }
        })
        .expect("answered question")
}

#[test]
fn a_summary_uses_question_order_and_separates_choices_from_notes_without_exposing_secrets() {
    let mut item = section("turn", 1, "");
    item["interactions"] = json!([{
        "id":"q","kind":"question","payload":{"questions":[
            {"id":"db","question":"Database?","options":[{"label":"SQL"},{"label":"SQL Server (Recommended)"},{"label":"SQLite"}]},
            {"id":"language","question":"Runtime?","options":[{"label":"Node"}]},
            {"id":"scope","question":"What else?","options":[]},
            {"id":"blank","question":"Skipped?","options":[]},
            {"id":"password","question":"Secret?","options":[],"isSecret":true}
        ]},
        "answer":{"outcome":"answered","answers":{
            "password":{"answers":["private value"],"note":"also private"},
            "blank":{"answers":[],"note":"  "},
            "scope":{"answers":[],"note":"  Docs  "},
            "language":{"answers":["Node.js only"]},
            "db":{"answers":["SQL Server (Recommended). Locally","SQLite — and in CI"],"note":"Keep both"}
        }}
    }]);
    let summary = summary_for(item);
    assert_eq!(summary.title, "Answered 4 questions");
    assert_eq!(
        summary
            .lines
            .iter()
            .map(|line| (line.question.as_str(), line.answer.as_str()))
            .collect::<Vec<_>>(),
        [
            (
                "Database?",
                "SQL Server, SQLite\nLocally\nand in CI\nKeep both"
            ),
            ("Runtime?", "Node.js only"),
            ("What else?", "Docs"),
            ("Secret?", "••••••")
        ]
    );
}

#[test]
fn timeout_and_dismissal_do_not_offer_an_answer_disclosure() {
    for (outcome, title) in [
        ("autoResolved", "No answer · the agent moved on"),
        ("cancelled", "Question dismissed"),
        ("answered", "Answered"),
    ] {
        let mut item = section("turn", 1, "");
        item["interactions"] = json!([{
            "id":"q","kind":"question","payload":question(),"answer":{"outcome":outcome}
        }]);
        let summary = summary_for(item);
        assert_eq!(summary.title, title);
        assert!(summary.lines.is_empty());
    }
}

#[test]
fn a_late_completion_and_stale_reconnect_cannot_replace_a_new_question() {
    let mut history = History::default();
    history.snapshot(snapshot(vec![], Some(question()), 41));
    let first = history.questions.current().unwrap().clone();
    assert!(history.questions.complete(&first));
    history.snapshot(snapshot(vec![], Some(question()), 41));
    assert!(ids(&history).is_empty());

    let mut next = question();
    next["questionId"] = "second".into();
    history.snapshot(snapshot(vec![], Some(next), 43));
    assert!(!history.questions.complete(&first));
    history.snapshot(snapshot(vec![], None, 42));
    assert_eq!(ids(&history), ["question:second"]);
}

#[test]
fn completed_plan_approval_is_a_worked_step_but_regular_questions_never_duplicate_there() {
    use crate::model::{Content, Turn};
    let mut turn = Turn::new(serde_json::from_value(assistant("turn", 1)).unwrap());
    turn.details(serde_json::from_value(json!({
        "itemId":"turn","entries":[
            {"key":"question_resolved:ask","position":4,"revision":5,
                "payload":{"sessionUpdate":"question_resolved","questionId":"ask","questions":question()["questions"],"outcome":"answered"}},
            {"key":"question_resolved:plan","position":6,"revision":7,
                "payload":{"sessionUpdate":"question_resolved","questionId":"plan","outcome":"answered",
                    "questions":[{"id":"exit_plan_mode","question":"Ready to implement this plan?","options":[]}],
                    "answers":{"exit_plan_mode":{"answers":["Keep planning"],"note":"Split the migration"}}}}
        ]
    })).unwrap()).unwrap();
    assert_eq!(turn.blocks.len(), 1);
    let Content::Tool(tool) = &turn.blocks.values().next().unwrap().content else {
        panic!()
    };
    assert_eq!(tool.title, "Ready to implement this plan?");
    assert!(
        matches!(&tool.parts[..], [crate::tool::Part::Code(body)] if body.text == "Keep planning\nNote: Split the migration")
    );
}

#[test]
fn a_reconnected_question_finishes_only_its_own_section_including_commentary() {
    let mut owner = assistant("turn", 1);
    owner["text"] = "I have a question.".into();
    owner["phase"] = "commentary".into();
    owner["interactions"] = json!([{"id":"ask","kind":"question","payload":question()}]);
    let mut history = History::default();
    history.snapshot(snapshot(
        vec![owner, assistant("next", 2)],
        Some(question()),
        12,
    ));
    assert!(!history.turns[0].item.is_generating);
    assert!(!history.turns[0].thinking);
    assert!(history.turns[0].response().is_some());
    assert!(history.turns[1].item.is_generating);
    assert_eq!(
        ids(&history),
        [
            "turn:planning",
            "turn:entry:",
            "question:ask",
            "next:planning",
            "next:activity"
        ]
    );
}

#[test]
fn resolution_of_an_unloaded_question_never_settles_an_unrelated_live_turn() {
    let mut history = History::default();
    history.snapshot(snapshot(vec![assistant("current", 5)], None, 10));
    let mut answer = question();
    answer["sessionUpdate"] = "question_resolved".into();
    answer["outcome"] = "answered".into();
    answer["answers"] = json!({"storage":{"answers":["local"]}});
    history.apply_interaction(11, &answer);
    assert!(history.turns[0].item.is_generating);
    assert_eq!(ids(&history), ["current:planning", "current:activity"]);
}

#[test]
fn a_replayed_page_before_the_resolution_cannot_move_the_answer_to_another_turn() {
    let mut history = History::default();
    let mut owner = section("owner", 1, "");
    owner["interactions"] = json!([{"id":"ask","kind":"question","payload":question()}]);
    history.snapshot(snapshot(vec![owner], Some(question()), 11));
    let mut answer = question();
    answer["sessionUpdate"] = "question_resolved".into();
    answer["outcome"] = "cancelled".into();
    history.apply_interaction(12, &answer);
    history.snapshot(snapshot(
        vec![section("unrelated", 2, "")],
        Some(question()),
        11,
    ));
    assert!(history.questions.current().is_none());
    assert_eq!(ids(&history), ["question:ask"]);
    assert_eq!(history.turns[0].item.id, "owner");
}

#[test]
fn an_event_item_cannot_swallow_the_fallback_question() {
    let mut history = History::default();
    let mut hidden = section("event", 2, "");
    hidden["origin"] = "event".into();
    history.snapshot(snapshot(
        vec![section("answer", 1, ""), hidden],
        Some(question()),
        10,
    ));
    assert_eq!(ids(&history), ["question:ask"]);
}

#[test]
fn connecting_a_plugin_from_a_prior_turn_leaves_the_current_question_in_place() {
    use crate::interaction::{Content, PluginState};
    let mut history = History::default();
    history.snapshot(snapshot(
        vec![section("first", 1, ""), section("request", 2, "")],
        Some(question()),
        12,
    ));
    let mut plugin = json!({
        "sessionUpdate":"plugin_setup", "chatItemId":"first", "setupId":"plugin-card","state":"pending",
        "request":{"plugin":"notes","catalogId":"notes","name":"Notes","reason":"On this machine","description":"Write notes. And more.","auth":"none"}
    });
    history.apply_interaction(13, &plugin);
    plugin["state"] = "connected".into();
    plugin["chatItemId"] = "request".into();
    history.apply_interaction(14, &plugin);
    assert_eq!(ids(&history), ["plugin:plugin-card", "question:ask"]);
    assert!(
        matches!(&history.turns[0].item.plugin_setups[0].content,Content::Plugin(request,PluginState::Connected)
        if request.summary()=="Write notes.")
    );
    assert_eq!(history.questions.current().unwrap().question_id, "ask");
}

#[test]
fn archived_prompts_stay_visible_without_registering_an_active_request() {
    let mut item = section("history", 1, "");
    item["interactions"] = json!([{"id":"ask","kind":"question","payload":question()}]);
    item["setupRequests"] =
        json!([{"questionId":"extension","presentation":"browserExtensionSetup"}]);
    let mut history = History::default();
    history.snapshot(snapshot(vec![item], None, 7));
    let archive = crate::rows::archive(&history, &Disclosure::default());
    assert_eq!(
        archive.iter().map(crate::Line::id).collect::<Vec<_>>(),
        ["question:extension", "question:ask"]
    );
    assert!(history.questions.current().is_none());
    assert!(ids(&history).is_empty());
}

#[test]
fn replacing_a_question_with_its_summary_releases_the_virtual_lists_focus_registration() {
    let mut history = History::default();
    let mut item = section("history", 1, "Answer");
    item["interactions"] = json!([{"id":"ask","kind":"question","payload":question()}]);
    history.snapshot(snapshot(vec![item.clone()], Some(question()), 9));
    let before = timeline(&history, &Disclosure::default());
    item["interactions"][0]["answer"] = json!({"outcome":"cancelled"});
    history.snapshot(snapshot(vec![item], None, 10));
    let after = timeline(&history, &Disclosure::default());
    assert_eq!(before.last().unwrap().id(), after.last().unwrap().id());
    assert!(before.last().unwrap().focuses_picker());
    assert!(!after.last().unwrap().focuses_picker());
    assert_eq!(crate::common_ends(&before, &after), (2, 0));
}
