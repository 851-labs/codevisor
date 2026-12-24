use crate::{
    action::{Delivery, Prompt},
    config::{Capability, Configuration, Pick, Scope},
    panels::goal_usage,
    question::{Draft, Request, implement, plan_prompt},
    session::{Detail, History},
    slash::{Availability, Command, Commands, Token},
};
use gpui_component::input::Rope;
use serde_json::{Value, json};

#[test]
fn adding_an_existing_transcript_image_keeps_its_uploaded_identity_in_the_draft() {
    let json = json!({
        "fileId":"server-image-id",
        "mimeType":"image/png",
        "kind":"image",
        "sizeBytes":485,
        "name":"Notes #2.png"
    });
    let original: desktop_transcript::Attachment = serde_json::from_value(json.clone()).unwrap();
    let file = crate::session::Attachment::from(original);
    assert_eq!(serde_json::to_value(file).unwrap(), json);
}

fn detail(body: Value) -> Detail {
    serde_json::from_value(body).unwrap()
}

#[test]
fn live_state_restores_the_visible_model_parameters_and_mode() {
    let chat = detail(json!({
        "eventCursor":49,"session":{"harnessId":"muse-code","agentSessionId":"agent","configSelections":{"model":"old"}},
        "promptQueue":[],
        "stateUpdates":[
            {"sessionUpdate":"available_commands_update","availableCommands":[]},
            {"sessionUpdate":"config_option_update","configOptions":[
                {"id":"speed","name":"Speed","currentValue":"standard","options":[{"name":"Standard","value":"standard"}]},
                {"id":"model","name":"Model","category":"model","currentValue":"muse-spark-1.3","options":[{"name":"muse-spark-1.3","value":"muse-spark-1.3"}]},
                {"id":"thought_level","name":"Reasoning","category":"thought_level","currentValue":"max","options":[{"name":"Max","value":"max"}]}
            ]},
            {"sessionUpdate":"current_mode_update","currentModeId":"plan-it"}
        ]
    }));
    let cap: Capability = serde_json::from_value(json!({
        "modes":{"currentModeId":"ask","availableModes":[
            {"id":"ask","name":"Ask","canonicalId":"ask"},
            {"id":"plan-it","name":"Plan","canonicalId":"plan"},
            {"id":"go","name":"Build","canonicalId":"fullAccess"}
        ]}
    }))
    .unwrap();
    let config = Configuration::resolve(&chat, Some(&cap));
    assert_eq!(config.model().unwrap().title(), "muse-spark-1.3");
    assert_eq!(config.summary(), "Max");
    assert_eq!(config.plan(), Some((true, Pick::Mode("go".into()))));
    assert!(!chat.fresh());
}

#[test]
fn fresh_chat_resolves_grouped_choices_and_escapes_inspection_queries() {
    let chat = detail(json!({
        "eventCursor":0,"session":{"harnessId":"a+b","cwd":"/a b/Δ","configSelections":{"provider.model":"x/y&z"}},
        "promptQueue":[],"conversation":[]
    }));
    assert!(chat.fresh());
    assert_eq!(
        Scope::new(&chat).path(),
        "/v1/capabilities?cwd=%2Fa+b%2F%CE%94&harnessId=a%2Bb&config.provider.model=x%2Fy%26z"
    );
    let cap:Capability=serde_json::from_value(json!({
        "configOptions":[{"id":"provider.model","name":"Model","category":"model","currentValue":"default",
            "options":[{"group":"org","name":"Organization","options":[{"name":"Preferred","value":"x/y&z"}]}]}]
    })).unwrap();
    let config = Configuration::resolve(&chat, Some(&cap));
    let model = config.model().unwrap();
    assert_eq!(model.title(), "Preferred");
    assert_eq!(model.options[0].group, "Organization");
}

#[test]
fn a_saved_model_missing_from_the_machine_requires_reselection_unless_the_session_reports_it() {
    let cap: Capability = serde_json::from_value(json!({"configOptions":[
        {"id":"model","name":"Model","currentValue":"new",
         "options":[{"name":"Available","value":"new"}]}
    ]}))
    .unwrap();
    let mut session = json!({"eventCursor":1,"promptQueue":[],"session":{
        "harnessId":"agent", "agentSessionId":"active", "configSelections":{"model":"old"}
    }});
    let chat = detail(session.clone());
    let config = Configuration::resolve(&chat, Some(&cap));
    assert!(config.requires_selection(&chat));
    session["stateUpdates"] = json!([{"sessionUpdate":"config_option_update","configOptions":[
        {"id":"model","name":"Model","currentValue":"old",
         "options":[{"name":"Original","value":"old"}]}
    ]}]);
    let chat = detail(session);
    let config = Configuration::resolve(&chat, Some(&cap));
    assert!(!config.requires_selection(&chat));
    assert_eq!(config.selected_model_name(&chat), Some("Original"));
    assert!(config.model().unwrap().offers("new"));
    assert!(!config.model().unwrap().offers("old"));
}

#[test]
fn a_fresh_chat_does_not_treat_reported_defaults_or_retired_parameters_as_picks() {
    let chat = detail(
        json!({"eventCursor":1,"session":{"harnessId":"agent","configSelections":{"effort":"retired"}},
        "promptQueue":[],"stateUpdates":[{"sessionUpdate":"config_option_update","configOptions":[
            {"id":"model","name":"Model","currentValue":"auto","options":[{"name":"Automatic","value":"auto"}]},
            {"id":"effort","name":"Reasoning","currentValue":"medium","options":[{"name":"Medium","value":"medium"}]}
        ]}]}),
    );
    let config = Configuration::resolve(&chat, None);
    assert!(config.requires_selection(&chat));
    assert_eq!(config.summary(), "Medium");
}

#[test]
fn a_catalog_default_is_not_an_explicit_model_pick() {
    let cap: Capability = serde_json::from_value(json!({"configOptions":[
        {"id":"provider.model","name":"Model","category":"model","currentValue":"auto",
            "options":[{"name":"Automatic","value":"auto"}]}
    ]}))
    .unwrap();
    let mut chat = detail(json!({"eventCursor":1,"session":{"harnessId":"a"},"promptQueue":[]}));
    let draft = Configuration::resolve(&chat, Some(&cap));
    assert!(draft.requires_selection(&chat));
    assert!(draft.model().unwrap().current_value.is_empty());

    chat.session.agent_session_id = "started".into();
    let existing = Configuration::resolve(&chat, Some(&cap));
    assert!(!existing.requires_selection(&chat));
    assert!(existing.model().unwrap().current_value.is_empty());
}

#[test]
fn queue_order_does_not_submit_system_or_already_steered_items() {
    let chat = detail(json!({"eventCursor":1,"session":{},"promptQueue":[
        {"id":"system","origin":"system","text":"startup"},
        {"id":"s","steered":true,"text":"working"},
        {"id":"a","text":"one"},{"id":"b","text":"two"},{"id":"c","text":"three"}
    ]}));
    assert_eq!(chat.reorder("a", "c").unwrap(), ["b", "c", "a"]);
    assert_eq!(chat.reorder("c", "a").unwrap(), ["c", "a", "b"]);
    assert_eq!(chat.reorder("s", "a"), None);
    assert_eq!(chat.reorder("a", "a"), None);
    assert!(chat.received("S"));
}

#[test]
fn prompt_recall_skips_unloaded_text_and_stops_after_editing() {
    let chat = detail(
        json!({"eventCursor":29,"session":{},"promptQueue":[],"items":[
            {"role":"user","text":"  first  "},{"role":"assistant","text":"reply"},
            {"role":"user","text":"first"},{"role":"user","text":"partial","textResource":{"fields":[{"sizeBytes":200}]}},
            {"role":"user","text":"last"},
            {"role":"user","text":"event","origin":"event"},
            {"role":"user","text":"forked","origin":"fork"},
            {"role":"user","text":"app action","attribution":{"kind":"app","viewId":"view","plugin":"Tools"}},
            {"role":"assistant","text":"","isGenerating":true}
        ]}),
    );
    assert!(chat.running());
    let mut history = History::default();
    history.update(&chat);
    assert_eq!(history.step("", true), Some("last"));
    assert_eq!(history.step("last", true), Some("first"));
    assert_eq!(history.step("first", true), None);
    assert_eq!(history.step("first", false), Some("last"));
    assert_eq!(history.step("last", false), Some(""));
    assert_eq!(history.step("new draft", true), None);
    history.step("", true);
    assert_eq!(history.step("changed", false), None);
}

#[test]
fn prompt_delivery_respects_running_turn_and_explicit_queue() {
    for (running, steering, explicit, expected) in [
        (false, false, true, "steer"),
        (true, false, false, "queue"),
        (true, true, false, "steer"),
        (true, true, true, "queue"),
    ] {
        let prompt = Prompt::new(
            "send".into(),
            Vec::new(),
            Delivery::resolve(running, steering, explicit),
        );
        let body = serde_json::to_value(&prompt).unwrap();
        assert_eq!(body["delivery"], expected);
        assert!(body.get("attribution").is_none());
        assert!(body.get("attachments").is_none());
        assert_ne!(body["clientActionId"], body["messageId"]);
        assert!(body["messageId"].is_string());
        assert!(body["clientActionId"].is_string());
    }
}

#[test]
fn question_answers_use_labels_in_display_order_and_require_other_text() {
    let request = serde_json::from_value(json!({"questionId":"req","questions":[
        {"id":"first","question":"Choose","options":[{"label":"Yes"}]},
        {"id":"colors","multiSelect":true,"allowsOther":true,"question":"Colors",
            "options":[{"id":"one","label":"Red"},{"id":"two","label":"Blue"}]}
    ]}))
    .unwrap();
    let mut draft = Draft::new(request);
    assert!(draft.choose(0, true));
    draft.navigate(true);
    assert!(!draft.choose(1, true));
    draft.choose(0, true);
    draft.choose(2, true);
    assert_eq!(draft.answers(), None);
    draft.set_text(" Green ".into());
    assert_eq!(
        serde_json::to_value(draft.answers()).unwrap(),
        json!({
            "first":{"answers":["Yes"]},"colors":{"answers":["Red","Blue","Green"]}
        })
    );
    draft.choose(2, true);
    assert!(draft.text().is_empty());
    draft.navigate(false);
    draft.choose(0, true);
    assert_eq!(
        serde_json::to_value(draft.answers()).unwrap(),
        json!({"colors":{"answers":["Red","Blue"]}})
    );
}

#[test]
fn post_turn_approval_dispatches_a_prompt_instead_of_a_question_answer() {
    let chat =
        detail(json!({"eventCursor":4,"session":{"pendingPlanApproval":true},"promptQueue":[]}));
    let mut draft = Draft::new(chat.approvals().unwrap());
    assert!(draft.request.approval);
    draft.choose(0, false);
    let answers = draft.answers().unwrap();
    assert!(implement(&answers));
    assert_eq!(
        plan_prompt(&answers).as_deref(),
        Some("Implement the plan.")
    );
    draft.choose(1, false);
    assert!(draft.feedback());
    assert_eq!(plan_prompt(&draft.answers().unwrap()), None);
    draft.set_text("  include tests ".into());
    let answers = draft.answers().unwrap();
    assert!(!implement(&answers));
    assert_eq!(plan_prompt(&answers).as_deref(), Some("include tests"));
    assert_eq!(
        serde_json::to_value(answers).unwrap(),
        json!({"exit_plan_mode":{"answers":["Keep planning"],"note":"include tests"}})
    );
}

#[test]
fn back_option_is_a_direct_answer_and_preserves_the_pending_request() {
    let request:Request=serde_json::from_value(json!({
        "questionId":"spec-1","questions":[{"id":"pick","question":"Which?","backOptionLabel":"Earlier","options":[{"label":"A"}]}]
    })).unwrap();
    let mut draft = Draft::new(request);
    draft.choose(0, true);
    assert_eq!(
        serde_json::to_value(draft.back_answer()).unwrap(),
        json!({"pick":{"answers":["Earlier"]}})
    );
    assert_eq!(
        serde_json::to_value(draft.answers()).unwrap(),
        json!({"pick":{"answers":["A"]}})
    );
}

#[test]
fn slash_commands_match_only_whole_tokens_at_the_caret() {
    for text in [
        "folder/file",
        "https://example",
        "/dir/sub",
        "$a/b",
        "/plan ",
        "price$thing",
    ] {
        assert_eq!(
            Token::parse(&Rope::from(text), text.len()..text.len(), &[]),
            None
        );
    }
    let text = "🐠 \n/PL next";
    let end = text.find(" next").unwrap();
    let token = Token::parse(&Rope::from(text), end..end, &[]).unwrap();
    assert_eq!(&text[token.range], "/PL");
    assert_eq!(Token::parse(&Rope::from(text), end - 1..end, &[]), None);
    assert_eq!(Token::parse(&Rope::from(text), 1..1, &[]), None);
}

#[test]
fn slash_and_dollar_rank_skills_without_overriding_native_invocations() {
    let native = serde_json::from_value(json!({
        "invocationPrefix":"$","commands":["compact","fork"],
        "skills":[{"name":"review","invocation":"$native","source":"project"}]
    }))
    .unwrap();
    let extra = serde_json::from_value::<Vec<_>>(json!([
        {"name":"Review"},{"name":"reviewer"},{"name":"code-review"}
    ]))
    .unwrap();
    let commands = Commands::merge(Some(&native), &extra);
    let config = Configuration {
        goals: true,
        ..Default::default()
    };
    let rows = |input: &str, running| {
        commands.matches(
            &Token::parse(&Rope::from(input), input.len()..input.len(), &[]).unwrap(),
            &config,
            None,
            Availability {
                has_agent: true,
                running,
                ..Default::default()
            },
        )
    };
    let matched = rows("$REVIEW", false);
    assert_eq!(
        matched.iter().map(|i| i.title.as_str()).collect::<Vec<_>>(),
        ["$native", "$reviewer", "$code-review"]
    );
    assert_eq!(matched[0].source, "Project");
    assert_eq!(rows("/fo", false)[0].command, Command::Fork);
    assert!(rows("/fo", true).is_empty());
    assert_eq!(rows("/go", false)[0].command, Command::Goal);
    assert!(rows("$go", false).is_empty());

    let before_session = commands.matches(
        &Token::parse(&Rope::from("/"), 1..1, &[]).unwrap(),
        &config,
        None,
        Availability {
            sent_first: true,
            editing_queue: true,
            ..Default::default()
        },
    );
    assert_eq!(
        before_session
            .iter()
            .filter(|row| row.command != Command::Insert)
            .map(|row| row.title.as_str())
            .collect::<Vec<_>>(),
        ["/compact"]
    );
}

#[test]
fn a_side_chat_keeps_matching_skills_but_never_offers_the_fork_command() {
    let native = serde_json::from_value(json!({
        "commands":["fork"], "invocationPrefix":"$",
        "skills":[{"name":"fork","invocation":"$fork"}]
    }))
    .unwrap();
    let commands = Commands::merge(Some(&native), &[]);
    let token = Token::parse(&Rope::from("/fork"), 5..5, &[]).unwrap();
    let matches = |is_side_chat| {
        commands
            .matches(
                &token,
                &Configuration {
                    is_side_chat,
                    ..Default::default()
                },
                None,
                Availability {
                    has_agent: true,
                    ..Default::default()
                },
            )
            .into_iter()
            .map(|i| i.command)
            .collect::<Vec<_>>()
    };
    assert_eq!(matches(false), [Command::Fork, Command::Insert]);
    assert_eq!(matches(true), [Command::Insert]);
}

#[test]
fn config_plan_fallback_and_persistent_restore_do_not_use_display_names_as_ids() {
    let config=Configuration{options:serde_json::from_value(json!([
        {"id":"model","name":"Model","currentValue":"a","options":[{"value":"a","name":"A"}]},
        {"id":"permissions","name":"Mode","category":"mode","currentValue":"p","options":[
            {"name":"Plan Mode","value":"p"},{"name":"Ask","value":"ask"},{"name":"Full Access","value":"y"}]},
        {"id":"reason","name":"Reasoning","category":"thought_level","currentValue":"persistent","options":[
            {"name":"Low","value":"l"},{"name":"High","value":"h"},{"name":"Persistent","value":"persistent"}]}
    ])).unwrap(),..Default::default()};
    assert_eq!(
        config.plan(),
        Some((
            true,
            Pick::Config {
                id: "permissions".into(),
                value: "y".into()
            }
        ))
    );
    assert_eq!(
        config.persistent(Some("h")),
        Some((
            true,
            Pick::Config {
                id: "reason".into(),
                value: "h".into()
            }
        ))
    );
    assert_eq!(
        config.persistent(Some("gone")),
        Some((
            true,
            Pick::Config {
                id: "reason".into(),
                value: "l".into()
            }
        ))
    );
}

#[test]
fn goal_usage_omits_zero_values_and_floors_partial_minutes() {
    for (tokens, seconds, expected) in [
        (0, 0., ""),
        (32, 59.9, "32 tokens · 59s"),
        (1500, 3600., "1.5k tokens · 1h"),
        (2_000_000, 90123.7, "2M tokens · 1d 1h 2m"),
    ] {
        let goal=serde_json::from_value(json!({"objective":"Ship","status":"active","tokensUsed":tokens,"timeUsedSeconds":seconds})).unwrap();
        assert_eq!(goal_usage(&goal), expected);
    }
}

#[test]
fn recall_keeps_position_across_page_boundaries_and_refreshes() {
    let chat = detail(
        json!({"eventCursor":7,"session":{"id":"chat"},"promptQueue":[],"nextBefore":"4",
        "items":[{"role":"user","text":"second"},{"sessionId":"other","role":"user","text":"elsewhere"}]}),
    );
    let mut history = History::default();
    assert!(history.update(&chat));
    assert_eq!(history.step("", true), Some("second"));
    assert_eq!(history.before("edited"), None);
    assert_eq!(history.before("second"), Some("4"));
    history.prepend(
        serde_json::from_value(json!({"items":[
            {"role":"user","text":"first"}, {"role":"user","text":"event","origin":"event"},
            {"role":"user","text":"marker","origin":"fork"}, {"sessionId":"other","role":"user","text":"elsewhere"},
            {"role":"user","text":"second"}
        ]}))
        .unwrap(),
    );
    assert!(!history.update(&chat));
    assert_eq!(history.step("second", true), Some("first"));
    assert_eq!(history.before("first"), None);
    assert_eq!(history.step("first", false), Some("second"));
}

#[test]
fn unavailable_model_blocks_the_default_until_a_new_selection_is_made() {
    let mut chat = detail(json!({"eventCursor":1,"session":{"agentSessionId":"id",
        "unavailableConfigSelections":{"model":"retired"}},"promptQueue":[]}));
    let cap: Capability = serde_json::from_value(json!({"configOptions":[
        {"id":"model","name":"Model","currentValue":"default","options":[{"name":"Default","value":"default"}]}
    ]})).unwrap();
    let config = Configuration::resolve(&chat, Some(&cap));
    assert!(config.requires_selection(&chat));
    assert!(config.model().unwrap().current_value.is_empty());
    chat.session.unavailable_config_selections.clear();
    assert!(!Configuration::resolve(&chat, Some(&cap)).requires_selection(&chat));
}

#[test]
fn recall_accepts_fully_inline_resources_measured_in_utf16_bytes() {
    let chat = detail(
        json!({"eventCursor":2,"session":{},"promptQueue":[],"items":[
            {"role":"user","text":"a🚀","textResource":{"fields":[{"name":"text","sizeBytes":6}]}},
            {"role":"user","text":"a🚀b","textResource":{"fields":[{"name":"text","sizeBytes":10}]}}
        ]}),
    );
    let mut history = History::default();
    history.update(&chat);
    assert_eq!(history.step("", true), Some("a🚀"));
}

#[test]
fn optional_question_fields_do_not_block_answering_an_approval() {
    let session = detail(
        json!({"eventCursor":1,"session":{"agentSessionId":null,"pendingPlanApproval":true},"pendingPlanApproval":null,"promptQueue":[],
        "pendingQuestion":{"questionId":"permission","message":null,"questions":[{
            "id":"approval","isApproval":true,"question":"Allow this command to run?",
            "multiSelect":null,"isSecret":null,"allowsOther":false,
            "options":[{"label":"Allow","description":null},{"label":"Allow for session"},{"label":"Deny"}]
        }]}}),
    );
    let mut question = Draft::new(session.approvals().unwrap());
    assert!(!question.request.approval);
    question.choose(1, false);
    assert_eq!(
        serde_json::to_value(question.answers()).unwrap(),
        json!({"approval":{"answers":["Allow for session"]}})
    );
}

#[test]
fn optional_queue_metadata_does_not_hide_editable_messages() {
    let chat = detail(json!({"eventCursor":1,"session":{},"promptQueue":[
        {"id":"a","text":"one","origin":null,"attachments":null,"steered":null,"attribution":{"plugin":"  Tools  "}},
        {"id":"b","text":"two"}
    ]}));
    assert_eq!(chat.queue().next().unwrap().sender(), Some("Tools"));
    assert_eq!(chat.reorder("a", "b").unwrap(), ["b", "a"]);
}

#[test]
fn app_echoes_cannot_acknowledge_a_typed_prompt_with_the_same_text_or_id() {
    let via = json!({"kind":"app","viewId":"view","plugin":"Tools"});
    let chat = detail(json!({"eventCursor":2,"session":{},"promptQueue":[
        {"id":"queued","text":"Run it","attribution":via}
    ],"items":[
        {"messageId":"stored","role":"user","text":"Run it","attribution":via},
        {"messageId":"typed","role":"user","text":"Run it"}
    ]}));
    assert!(!chat.received("queued"));
    assert!(!chat.received("stored"));
    assert!(chat.received("typed"));
}

#[test]
fn nullable_skill_metadata_keeps_the_native_invocation() {
    let native = serde_json::from_value(json!({
        "invocationPrefix":"$","commands":null,
        "skills":[{"name":"review","invocation":"$native","source":null,"description":null}]
    }))
    .unwrap();
    let commands = Commands::merge(Some(&native), &[]);
    let token = Token::parse(&Rope::from("/rev"), 4..4, &[]).unwrap();
    let rows = commands.matches(
        &token,
        &Configuration::default(),
        None,
        Availability::default(),
    );
    assert_eq!(rows[0].title, "$native");
}

#[test]
fn slash_commands_ignore_text_inside_quote_badges() {
    let content = crate::quotes::restore(
        "<codevisor-quote role=\"user\" message=\"a\">try /plan</codevisor-quote> /goal".into(),
    );
    let text = Rope::from(content.text().as_ref());
    let end = content.tokens()[0].range().end;
    assert_eq!(Token::parse(&text, end..end, content.tokens()), None);
    let token = Token::parse(&text, text.len()..text.len(), content.tokens()).unwrap();
    assert_eq!(&content.text()[token.range], "/goal");
}
