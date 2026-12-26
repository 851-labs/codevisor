use super::{Capability, Configuration, detail, json};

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
fn catalog_rejection_applies_only_to_drafts_and_does_not_override_live_options() {
    let capability: Capability = serde_json::from_value(json!({
        "unappliedConfigSelections":{"model":"old"},
        "configOptions":[{"id":"model","name":"Model","currentValue":"new",
            "options":[{"name":"New","value":"new"}]}]
    }))
    .unwrap();
    let mut chat = detail(json!({"eventCursor":1,"promptQueue":[],
        "session":{"harnessId":"agent","configSelections":{"model":"old"}},
        "stateUpdates":[{"sessionUpdate":"config_option_update","configOptions":[
            {"id":"model","name":"Model","currentValue":"old",
             "options":[{"name":"Original","value":"old"}]}
        ]}]
    }));
    let resolve = |chat: &_| Configuration::resolve(chat, Some(&capability));
    assert_eq!(resolve(&chat).unavailable.as_deref(), Some("old"));
    assert!(resolve(&chat).requires_selection(&chat));

    chat.session.agent_session_id = "live".into();
    let live = resolve(&chat);
    assert!(!live.requires_selection(&chat));
    assert_eq!(live.selected_model_name(&chat), Some("Original"));
    assert!(live.model().unwrap().offers("new"));
    assert!(!live.model().unwrap().offers("old"));

    chat.session
        .unavailable_config_selections
        .insert("model".into(), "old".into());
    assert!(resolve(&chat).requires_selection(&chat));
}
