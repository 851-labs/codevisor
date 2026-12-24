use super::{Action, Runner, detail, opened};
use crate::{
    config::{Capability, Configuration, Pick},
    model_change::ModelChange,
    model_picker::{Model, PickerEvent},
};
use serde_json::json;
use std::collections::BTreeMap;

fn codex() -> Capability {
    serde_json::from_value(json!({
        "harness":{"id":"codex","enabled":true},
        "configOptions":[
            {"id":"model","name":"Model","currentValue":"first",
             "options":[{"name":"First","value":"first"},{"name":"Latest","value":"second"}]},
            {"id":"effort","name":"Reasoning","currentValue":"low",
             "options":[{"name":"Low","value":"low"},{"name":"High","value":"high"}]},
            {"id":"speed","name":"Speed","currentValue":"standard",
             "options":[{"name":"Fast","value":"fast"},{"name":"Standard","value":"standard"}]},
            {"id":"mode","name":"Mode","currentValue":"plan","options":[{"name":"Plan","value":"plan"}]},
            {"id":"other","name":"Unknown","currentValue":"one","options":[{"name":"One","value":"one"}]}
        ],
        "supportsGoals":true,"supportsSteering":true,
        "modes":{"currentModeId":"plan","availableModes":[{"id":"plan","name":"Plan"}]}
    })).unwrap()
}

#[test]
fn verified_session_selections_win_over_old_transcript_configuration() {
    let mut response = opened();
    response["session"]["configSelections"] = json!({"model":"second","effort":"high"});
    response["transcript"]["stateUpdates"] = json!([{
        "sessionUpdate":"config_option_update","configOptions":[
            {"id":"model","name":"Model","currentValue":"first",
             "options":[{"name":"First","value":"first"}]}
        ]
    }]);
    let chat = detail(response, json!([])).unwrap();
    let config = Configuration::resolve(&chat, Some(&codex()));
    assert_eq!(config.selected_model_name(&chat), Some("Latest"));
    assert_eq!(
        config.parameters().map(|s| s.title()).collect::<Vec<_>>(),
        ["High", "Standard"]
    );
    assert!(config.mode_title().is_none());
    assert!(config.plan().is_none());
    assert!(!config.goals && !config.steering);
    assert!(!config.requires_selection(&chat));
}

fn selection(id: &str, value: &str) -> bool {
    Runner::action(Action::Pick(Pick::Config {
        id: id.into(),
        value: value.into(),
    }))
    .is_ok()
}

#[test]
fn settings_follow_cloud_field_names_and_utf16_size_limits() {
    for id in ["model", "speed", "effort"] {
        assert!(selection(id, &"🦀".repeat(256)));
        assert!(!selection(id, &("🦀".repeat(256) + "x")));
        assert!(!selection(id, "   "));
    }
    for id in ["mode", "speed ", "reasoning", "MODEL", "account", ""] {
        assert!(!selection(id, "high"));
    }
}

fn change(harness: &str, field: Option<&str>, switch: bool) -> Action {
    Action::ChooseModel(ModelChange {
        model: Model {
            harness: harness.into(),
            field: field.map(str::to_owned),
            name: "Latest".into(),
            value: "second".into(),
        },
        switch,
        account: None,
        cwd: "/repo".into(),
        remembered: BTreeMap::new(),
        saved: BTreeMap::new(),
    })
}

#[test]
fn changing_the_model_cannot_change_the_managed_provider() {
    assert!(Runner::action(change("codex", Some("model"), false)).is_ok());
    for action in [
        change("codex", Some("model"), true),
        change("codex", None, false),
        change("codex", Some("speed"), false),
        change("other", Some("model"), false),
    ] {
        assert!(Runner::action(action).is_err());
    }
}

#[test]
fn a_picker_refresh_revokes_old_choices_and_management_actions() {
    let chat = detail(opened(), json!([])).unwrap();
    let mut cap = codex();
    let model = cap.model().unwrap();
    let next = PickerEvent::Model(Model::from_setting("codex", model, "second").unwrap());
    let high = PickerEvent::Setting {
        id: "effort".into(),
        value: "high".into(),
    };
    let config = Configuration::resolve(&chat, Some(&cap));
    assert!(config.offers_runner_event(&next));
    assert!(config.offers_runner_event(&high));
    assert!(!config.offers_runner_event(&PickerEvent::Manage(None)));
    assert!(!config.offers_runner_event(&PickerEvent::Mode("plan".into())));
    cap.config_options[0].options.pop();
    cap.config_options[1].options.pop();
    let updated = Configuration::resolve(&chat, Some(&cap));
    assert!(!updated.offers_runner_event(&next));
    assert!(!updated.offers_runner_event(&high));
}

#[test]
fn missing_capabilities_never_gate_an_existing_chat_on_a_stale_transcript() {
    let mut response = opened();
    response["session"]["configSelections"] = json!({"model":"retired"});
    let chat = detail(response, json!([])).unwrap();
    let config = Configuration::resolve(&chat, None);
    assert!(!config.requires_selection(&chat));
    assert!(config.model().is_none());
    let current = Configuration::resolve(&chat, Some(&codex()));
    assert!(current.requires_selection(&chat));
    assert_eq!(current.unavailable.as_deref(), Some("retired"));
    assert!(current.model().unwrap().offers("second"));
}
