use super::*;

#[test]
fn resolves_grouped_models_and_parameters_without_leaking_other_harnesses() {
    let mut catalog: Catalog=serde_json::from_value(json!({
        "harnesses": [
            {"harness": {"id": "offline", "name": "Offline"}, "configOptions": []},
            {
                "harness": {"id": "cli", "name": "CLI"},
                "configOptions": [
                    {
                        "id": "engine",
                        "category": "model",
                        "name": "Model",
                        "currentValue": "m1",
                        "options": [
                            {
                                "group": "g",
                                "name": "Group",
                                "options": [{"name": "One", "value": "m1"}, {"name": "Two", "value": "m2"}]
                            }
                        ]
                    },
                    {
                        "id": "mode",
                        "name": "Mode",
                        "currentValue": "ask",
                        "options": [{"name": "Ask", "value": "ask"}]
                    },
                    {
                        "id": "speed",
                        "category": "speed",
                        "name": "Speed",
                        "currentValue": "invalid",
                        "options": [{"name": "Fast", "value": "fast"}]
                    },
                    {
                        "id": "effort",
                        "category": "thought_level",
                        "name": "Thought",
                        "currentValue": "high",
                        "options": [{"name": "High", "value": "high"}]
                    }
                ]
            }
        ]
    })).unwrap();
    catalog.normalize(None, &Selections::from([("engine".into(), "m2".into())]));
    let cap = catalog.selected().unwrap();
    assert_eq!(cap.model().unwrap().current_name(), "Two");
    assert_eq!(
        cap.parameters()
            .iter()
            .map(|p| p.id.as_str())
            .collect::<Vec<_>>(),
        ["effort", "speed"]
    );
    assert_eq!(cap.selections()["speed"], "fast");
    catalog.normalize(Some("other"), &Selections::new());
    assert!(catalog.selected().is_none());
}

#[test]
fn stale_models_on_disabled_and_unavailable_harnesses_are_not_create_choices() {
    let capability = |id: &str, enabled: bool, state: &str| {
        json!({
            "harness": {"id": id, "name": id, "enabled": enabled, "readiness": {"state": state}},
            "configOptions": [{
                "id":"model","category":"model","name":"Model",
                "currentValue":"m","options":[{"name":"Model","value":"m"}]
            }]
        })
    };
    let mut catalog: Catalog = serde_json::from_value(json!({
        "harnesses": [
            capability("disabled", false, "ready"),
            capability("uninstalled", true, "unavailable"),
            capability("usable", true, "ready")
        ]
    }))
    .unwrap();
    catalog.normalize(None, &Selections::new());
    assert_eq!(catalog.selected().unwrap().harness.id, "usable");
    assert_eq!(catalog.harnesses.len(), 1);
}

#[test]
fn model_query_preserves_special_characters() {
    let path = capability_path(
        Some("foo+bar"),
        &Selections::from([("a.b".into(), "A&B / C".into())]),
    );
    assert_eq!(
        path,
        "/v1/capabilities?cwd=&harnessId=foo%2Bbar&config.a.b=A%26B+%2F+C"
    );
}

#[test]
fn remembered_harness_uses_its_own_model_field_and_falls_back_if_unavailable() {
    let capability = |id: &str| {
        json!({
            "harness":{"id":id, "name":id},
            "configOptions":[{"id":"engine", "name":"Engine", "category":"model",
                "currentValue":"one","options":[
                    {"name":"One","value":"one"}, {"name":"Two","value":"two"}
                ]}]
        })
    };
    let mut catalog: Catalog = serde_json::from_value(json!({
        "harnesses":[capability("first"), capability("other")]
    }))
    .unwrap();
    catalog.normalize(None, &Selections::new());
    let seed = |harness: &str, model: &str| Some((harness.to_owned(), model.to_owned()));
    let mut remembered = catalog.clone();
    assert_eq!(
        remembered.seed(seed("other", "two")).as_deref(),
        Some("one")
    );
    assert_eq!(remembered.selected().unwrap().harness.id, "other");
    assert_eq!(remembered.selected().unwrap().selections()["engine"], "two");
    assert_eq!(remembered.harnesses[0].selections()["engine"], "one");
    let mut pending = Pick {
        harness: "other".into(),
        field: "engine".into(),
        value: "two".into(),
    };
    let change = catalog.choose(pending.clone(), None).unwrap().unwrap();
    assert_eq!(change.model_name(), Some("Two"));
    assert!(change.session_request().is_none());
    assert_eq!(catalog.selected().unwrap().harness.id, "first");
    assert!(
        catalog
            .choose(pending.clone(), Some("existing".into()))
            .is_err()
    );
    let mut resolved = catalog.clone();
    resolved.accept(change.capability);
    assert_eq!(resolved.selected().unwrap().harness.id, "other");
    assert_eq!(resolved.selected().unwrap().selections()["engine"], "two");
    pending.field = "speed".into();
    assert!(catalog.choose(pending, None).is_err());
    let mut stale = catalog.clone();
    assert_eq!(stale.seed(seed("other", "removed")), None);
    assert_eq!(stale.selected().unwrap().harness.id, "other");
    assert_eq!(stale.selected().unwrap().selections()["engine"], "one");
    assert_eq!(catalog.seed(seed("missing", "two")), None);
    assert_eq!(catalog.selected().unwrap().harness.id, "first");
    assert_eq!(catalog.selected().unwrap().selections()["engine"], "one");
}

#[test]
fn a_parameter_is_local_for_a_draft_and_waits_for_the_session_when_editing() {
    let mut catalog: Catalog = serde_json::from_value(json!({
        "harnesses":[{"harness":{"id":"cli","name":"CLI"}, "configOptions":[
            {"id":"model","category":"model","name":"Model","currentValue":"m",
                "options":[{"name":"M","value":"m"}]},
            {"id":"level","category":"thought_level","name":"Reasoning","currentValue":"high",
                "options":[{"name":"High","value":"high"},{"name":"Low","value":"low"}]}
        ]}]
    }))
    .unwrap();
    let pick = |value: &str| Pick {
        harness: "cli".into(),
        field: "level".into(),
        value: value.into(),
    };
    let session = Some("a/b".to_owned());
    let pending = catalog
        .choose(pick("low"), session.clone())
        .unwrap()
        .unwrap();
    assert_eq!(pending.model_name(), None);
    assert_eq!(
        pending.session_request(),
        Some((
            "/v1/sessions/a%2Fb/config".into(),
            json!({"configId":"level","value":"low"})
        ))
    );
    assert_eq!(catalog.selected().unwrap().selections()["level"], "high");
    assert!(catalog.choose(pick("high"), session).unwrap().is_none());
    assert!(catalog.choose(pick("missing"), None).is_err());
    assert!(catalog.choose(pick("low"), None).unwrap().is_none());
    assert_eq!(catalog.selected().unwrap().selections()["level"], "low");
}

fn configured(harness: &str, model: &str, level: &str) -> Capability {
    serde_json::from_value(json!({
        "harness": {"id":harness, "name":harness},
        "configOptions":[
            {"id":"model","name":"Model","currentValue":model,
             "options":[{"name":"One","value":"one"},{"name":"Two","value":"two"}]},
            {"id":"level","name":"Effort","currentValue":level,
             "options":[{"name":"High","value":"high"},{"name":"Low","value":"low"}]}
        ]
    }))
    .unwrap()
}

#[test]
fn returning_to_a_machine_restores_only_parameters_valid_for_the_same_model() {
    let draft = configured("cli", "one", "low").draft().unwrap();
    for (harness, model, expected) in [
        ("cli", "one", "low"),
        ("cli", "two", "high"),
        ("other", "one", "high"),
    ] {
        let mut refreshed = configured(harness, model, "high");
        refreshed.restore(draft.clone());
        assert_eq!(refreshed.selections()["level"], expected);
    }
    let mut refreshed = configured("cli", "one", "high");
    refreshed.options[1]
        .options
        .retain(|choice| choice.value != "low");
    refreshed.restore(draft);
    assert_eq!(refreshed.selections()["level"], "high");
}

#[test]
fn a_rejected_model_or_different_harness_cannot_replace_the_selected_capability() {
    let mut selected = configured("cli", "two", "high");
    let mut rejected = configured("cli", "one", "low");
    rejected.unapplied.insert("model".into(), "two".into());
    rejected.apply(&selected.selections());
    assert_eq!(rejected.model().unwrap().current_value, "one");
    for reply in [
        rejected,
        configured("other", "two", "low"),
        configured("cli", "one", "low"),
    ] {
        assert!(
            selected
                .accept_resolution(Catalog {
                    harnesses: vec![reply],
                    active: 0,
                })
                .is_err()
        );
        assert_eq!(selected.selections()["level"], "high");
    }
}
