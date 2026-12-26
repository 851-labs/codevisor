use super::*;
use serde_json::{Value, json};

fn change(from: &str, value: &str, id: u128) -> Change {
    Change {
        from: from.into(),
        value: value.into(),
        action: Uuid::from_u128(id),
    }
}

fn settings() -> FollowUpSettings {
    FollowUpSettings {
        harness: "studio".into(),
        account: Some("first".into()),
        field: Some("model".into()),
        original: "a".into(),
        model: Some(change("a", "b", 1)),
        parameters: BTreeMap::from([("effort".into(), change("low", "high", 2))]),
        mode: Some(change("work", "plan", 3)),
    }
}

fn response(model: &str, effort: &str, mode: &str) -> Value {
    json!({
        "session":{"id":"session","workspaceId":"workspace","serverId":"host",
          "harnessId":"studio","harnessAccountId":"first","agentSessionId":"active",
          "configSelections":{"model":model,"effort":effort}},
        "eventCursor":4, "promptQueue":[],
        "stateUpdates":[
            {"sessionUpdate":"config_option_update","configOptions":[
                {"id":"model","category":"model","name":"Model","currentValue":model,
                  "options":[{"value":"a","name":"A"},{"value":"b","name":"B"},{"value":"c","name":"C"}]},
                {"id":"effort","category":"thought_level","name":"Effort","currentValue":effort,
                  "options":[{"value":"low","name":"Low"},{"value":"high","name":"High"}]}
            ]},
            {"sessionUpdate":"current_mode_update","currentModeId":mode}
        ]
    })
}

fn step(plan: &FollowUpSettings, data: Value) -> Result<Option<(Pick, Uuid)>> {
    let detail = serde_json::from_value(data).unwrap();
    plan.step(&detail, "host", "workspace", "session")
}

#[test]
fn restores_the_same_action_ids_and_only_applies_the_remaining_settings() {
    let saved = serde_json::to_vec(&settings()).unwrap();
    let restored = serde_json::from_slice(&saved).unwrap();
    for (model, effort, mode, expected) in [
        (
            "a",
            "low",
            "work",
            Some((
                Pick::Config {
                    id: "model".into(),
                    value: "b".into(),
                },
                Uuid::from_u128(1),
            )),
        ),
        (
            "b",
            "low",
            "work",
            Some((
                Pick::Config {
                    id: "effort".into(),
                    value: "high".into(),
                },
                Uuid::from_u128(2),
            )),
        ),
        (
            "b",
            "high",
            "work",
            Some((Pick::Mode("plan".into()), Uuid::from_u128(3))),
        ),
        ("b", "high", "plan", None),
    ] {
        assert_eq!(
            step(&restored, response(model, effort, mode)).unwrap(),
            expected
        );
    }
}

#[test]
fn changes_in_ownership_or_a_user_edit_stop_delivery() {
    for field in [
        "id",
        "workspaceId",
        "serverId",
        "harnessId",
        "harnessAccountId",
    ] {
        let mut v = response("a", "low", "work");
        v["session"][field] = json!("other");
        assert!(step(&settings(), v).is_err(), "{field}");
    }
    let mut v = response("a", "low", "work");
    v["session"]["isArchived"] = json!(true);
    assert!(step(&settings(), v).is_err());
    for v in [
        response("c", "low", "work"),
        response("b", "medium", "work"),
        response("b", "high", "other"),
    ] {
        assert!(step(&settings(), v).is_err());
    }
}

#[test]
fn removed_or_ambiguous_parameters_cannot_release_the_queue() {
    let mut v = response("b", "low", "work");
    let mut duplicate = v.clone();
    let options = duplicate["stateUpdates"][0]["configOptions"]
        .as_array_mut()
        .unwrap();
    options.push(options[1].clone());
    assert!(step(&settings(), duplicate).is_err());
    v["stateUpdates"][0]["configOptions"][1]["options"] = json!([]);
    assert!(step(&settings(), v).is_err());
    let mut unavailable = response("b", "high", "plan");
    unavailable["session"]["unavailableConfigSelections"] = json!({"model":"b"});
    assert!(step(&settings(), unavailable).is_err());
}

#[test]
fn a_saved_change_cannot_choose_an_unrelated_config_field_or_share_an_action_id() {
    let mut invalid = settings();
    invalid
        .parameters
        .insert("model".into(), change("b", "c", 4));
    assert!(step(&invalid, response("b", "high", "plan")).is_err());
    let mut invalid = settings();
    invalid.mode.as_mut().unwrap().action = Uuid::from_u128(2);
    assert!(step(&invalid, response("a", "low", "work")).is_err());
}

fn catalog(account: &str) -> Catalog {
    let response = response("a", "low", "work");
    serde_json::from_value(json!({"harnesses":[{
        "harness":{"id":"studio","auth":{"activeAccountId":account}},
        "configOptions":response["stateUpdates"][0]["configOptions"],
        "modes":{"currentModeId":"work","availableModes":[
            {"id":"work","name":"Work"},{"id":"plan","name":"Plan"}]}
    }]}))
    .unwrap()
}

#[test]
fn choosing_a_new_model_clears_only_dependent_settings_and_preserves_the_opening() {
    let base = catalog("first");
    let opening = base.current_model("studio").unwrap();
    let other = base.find(&("studio".into(), "b".into())).unwrap();
    let initial = ComposerConfig::resolve(&base, &opening, &mut Default::default()).unwrap();
    let mut staged = FollowUpSettings::new(&base, &opening).unwrap();
    let mut config = initial.clone();
    assert!(staged.configure(
        &mut config,
        &PickerEvent::Setting {
            id: "effort".into(),
            value: "high".into()
        }
    ));
    assert!(staged.configure(&mut config, &PickerEvent::Mode("plan".into())));
    assert_eq!(
        initial
            .options()
            .iter()
            .find(|s| s.id == "effort")
            .unwrap()
            .current_value,
        "low"
    );
    assert_eq!(initial.current_mode(), Some("work"));
    assert!(staged.select_model(&base, &opening, &other));
    assert!(staged.parameters.is_empty());
    assert_eq!(staged.selected(&base, &opening), Some(other.clone()));
    assert!(staged.selected(&catalog("second"), &opening).is_none());
    assert!(staged.selected(&base, &other).is_none());
    assert!(!staged.select_model(
        &base,
        &opening,
        &Model {
            harness: "elsewhere".into(),
            ..other
        }
    ));
    assert!(staged.select_model(&base, &opening, &opening));
    assert_eq!(
        staged.restore(initial).unwrap().current_mode(),
        Some("plan")
    );
    assert!(staged.configure(&mut config, &PickerEvent::Mode("work".into())));
    assert!(staged.is_empty());
}

#[test]
fn reverting_parameters_removes_the_write_and_invalid_values_leave_it_unchanged() {
    let base = catalog("first");
    let opening = base.current_model("studio").unwrap();
    let mut config = ComposerConfig::resolve(&base, &opening, &mut Default::default()).unwrap();
    let mut settings = FollowUpSettings::new(&base, &opening).unwrap();
    let effort = |value: &str| PickerEvent::Setting {
        id: "effort".into(),
        value: value.into(),
    };
    assert!(settings.configure(&mut config, &effort("high")));
    let saved = settings.clone();
    assert!(!settings.configure(&mut config, &effort("not-supported")));
    assert!(!settings.configure(&mut config, &effort("high")));
    assert!(!settings.configure(&mut config, &PickerEvent::Mode("missing".into())));
    assert!(saved == settings);
    assert!(settings.configure(&mut config, &effort("low")));
    assert!(settings.is_empty());
}

#[test]
fn a_queued_or_different_opening_is_not_ready_for_new_chat_settings() {
    let mut data = response("a", "low", "work");
    data["promptQueue"] = json!([{"id":"our-id","text":"still queued"}]);
    let mut detail: Detail = serde_json::from_value(data.clone()).unwrap();
    assert!(!FollowUpSettings::started(&detail, Some("our-id")));
    data["items"] = json!([{"role":"user","sessionId":"session","messageId":"different"}]);
    detail = serde_json::from_value(data.clone()).unwrap();
    assert!(!FollowUpSettings::started(&detail, Some("our-id")));
    data["items"][0]["messageId"] = json!("our-id");
    detail = serde_json::from_value(data.clone()).unwrap();
    assert!(FollowUpSettings::started(&detail, Some("our-id")));
    assert!(!FollowUpSettings::started(&detail, None));
    data["goal"] = json!({"objective":"my goal","status":"active"});
    detail = serde_json::from_value(data).unwrap();
    assert!(FollowUpSettings::started(&detail, None));
    detail.session.agent_session_id.clear();
    assert!(!FollowUpSettings::started(&detail, Some("our-id")));
}

#[test]
fn a_saved_mode_must_still_be_offered_by_the_opening_harness() {
    let mut settings = settings();
    let catalog = catalog("first");
    let model = catalog.current_model("studio").unwrap();
    assert!(settings.selected(&catalog, &model).is_some());
    settings.mode.as_mut().unwrap().value = "removed".into();
    assert!(settings.selected(&catalog, &model).is_none());
}
