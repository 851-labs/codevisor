use super::*;
use desktop_chat::model_picker::Catalog;
use serde_json::json;

#[test]
fn runner_keeps_model_and_parameters_even_when_codex_advertises_plan_mode() {
    let catalog: Catalog = serde_json::from_value(json!({"harnesses":[{
        "harness":{"id":"codex","readiness":{"state":"ready"}},
        "configOptions":[
            {"id":"model","name":"Model","currentValue":"m",
             "options":[{"value":"m","name":"Model M"}]},
            {"id":"effort","category":"thought_level","name":"Reasoning","currentValue":"high",
             "options":[{"value":"high","name":"High"},{"value":"low","name":"Low"}]}
        ],
        "modes":{"currentModeId":"plan","availableModes":[
            {"id":"plan","name":"Plan","canonicalId":"plan"},
            {"id":"agent-full-access","name":"Agent","canonicalId":"fullAccess"}
        ]}
    }]}))
    .unwrap();
    let model = catalog.find(&("codex".into(), "m".into())).unwrap();
    let config =
        composer::ComposerConfig::resolve(&catalog, &model, &mut Default::default()).unwrap();
    let selection = ModelSelection::Ready {
        model,
        config,
        scoped: None,
    };
    let runner = selection.controls(true);
    assert_eq!(runner.selected, Some(("codex", "Model M")));
    assert_eq!(runner.parameters.as_deref(), Some("High"));
    assert!(runner.mode.is_none());
    assert!(runner.exit_plan.is_none());

    let saved = BTreeMap::from([
        ("model".into(), "m".into()),
        ("effort".into(), "low".into()),
        ("speed".into(), "standard".into()),
    ]);
    let staged = selection.staged_controls(&saved);
    assert_eq!(staged.selected, Some(("codex", "Model M")));
    assert_eq!(staged.parameters.as_deref(), Some("Low"));
    assert!(staged.mode.is_none() && staged.exit_plan.is_none());

    let server = selection.controls(false);
    assert_eq!(server.mode, Some("Plan"));
    assert_eq!(
        server.exit_plan,
        Some(PickerEvent::Mode("agent-full-access".into()))
    );
}

#[test]
fn a_restored_runner_shows_its_locked_settings_before_the_catalog_loads() {
    let saved = BTreeMap::from([
        ("model".into(), "chosen".into()),
        ("effort".into(), "low".into()),
        ("speed".into(), "fast".into()),
    ]);
    let selection = ModelSelection::Empty;
    let controls = selection.staged_controls(&saved);
    assert_eq!(controls.selected, Some(("codex", "chosen")));
    assert_eq!(controls.parameters.as_deref(), Some("low · fast"));
    assert!(controls.mode.is_none() && controls.exit_plan.is_none());
}
