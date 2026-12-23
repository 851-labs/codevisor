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
