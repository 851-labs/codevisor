use super::*;
use serde_json::json;

const DEFAULT: &str = "opencode/big-pickle";
const PICK: &str = "opencode/muse-ember-1.1-free";

fn catalog(current: &str) -> Catalog {
    serde_json::from_value(json!({"harnesses":[{
        "harness":{"id":"opencode","enabled":true,"auth":{"activeAccountId":"team"}},
        "configOptions":[
            {"id":"model","name":"Model","category":"model","currentValue":current,
             "options":[{"name":"Default","value":DEFAULT},{"name":"Picked","value":PICK}]}
        ]
    }]}))
    .unwrap()
}

fn picked(base: &Catalog) -> Model {
    base.find(&("opencode".into(), PICK.into())).unwrap()
}

#[test]
fn draft_keeps_an_advertised_opencode_pick_when_inspection_repeats_the_default() {
    let base = catalog(DEFAULT);
    let inspection = catalog(DEFAULT);
    let model = picked(&base);
    let mut values = BTreeMap::new();
    let draft = ComposerConfig::resolve_draft(&base, Some(&inspection), &model, &mut values)
        .expect("OpenCode lists the model in both responses");
    assert_eq!(draft.options().len(), 1);
    assert!(draft.model_only());
    assert_eq!(draft.options()[0].current_value, PICK);
    assert_eq!(
        model.selections(&values),
        BTreeMap::from([("model".into(), PICK.into())])
    );
    assert!(inspection.default_settings(&model).is_none());
    assert_eq!(base.current_model("opencode").unwrap().value, DEFAULT);
}

fn with_effort(current: &str) -> Catalog {
    let mut scoped = catalog(current);
    scoped.harnesses[0].config_options.push(
        serde_json::from_value(json!({
            "id":"effort","name":"Effort","category":"thought_level","currentValue":"low",
            "options":[{"name":"High","value":"high"},{"name":"Low","value":"low"}]
        }))
        .unwrap(),
    );
    scoped
}

#[test]
fn another_models_effort_never_leaks_into_the_draft() {
    let base = catalog(DEFAULT);
    let scoped = with_effort(DEFAULT);
    let model = picked(&base);
    let draft =
        ComposerConfig::resolve_draft(&base, Some(&scoped), &model, &mut BTreeMap::new()).unwrap();
    assert!(draft.model_only());
    assert_eq!(draft.options().len(), 1);
    let mut parameters = BTreeMap::from([("effort".into(), "high".into())]);
    assert!(ComposerConfig::resolve_draft(&base, Some(&scoped), &model, &mut parameters).is_none());
    assert_eq!(parameters["effort"], "high");
    let confirmed =
        ComposerConfig::resolve_draft(&base, Some(&with_effort(PICK)), &model, &mut parameters)
            .unwrap();
    assert!(!confirmed.model_only());
    assert_eq!(
        confirmed
            .options()
            .iter()
            .find(|s| s.id == "effort")
            .unwrap()
            .current_value,
        "high"
    );
}

#[test]
fn listing_alone_does_not_substitute_for_a_scoped_response_or_an_explicit_rejection() {
    let base = catalog(DEFAULT);
    let model = picked(&base);
    let mut values = BTreeMap::new();
    assert!(ComposerConfig::resolve_draft(&base, None, &model, &mut values).is_none());
    let mut scoped = catalog(DEFAULT);
    scoped.harnesses[0].inspection_failed = true;
    assert!(ComposerConfig::resolve_draft(&base, Some(&scoped), &model, &mut values).is_none());
    scoped.harnesses[0].inspection_failed = false;
    scoped.harnesses[0]
        .unapplied_config_selections
        .insert("model".into(), PICK.into());
    assert!(ComposerConfig::resolve_draft(&base, Some(&scoped), &model, &mut values).is_none());
    scoped.harnesses[0].config_options[0].current_value = PICK.into();
    assert!(ComposerConfig::resolve_draft(&base, Some(&scoped), &model, &mut values).is_none());
}

#[test]
fn account_changes_invalidate_even_matching_models_and_parameters() {
    let base = catalog(DEFAULT);
    for current in [DEFAULT, PICK] {
        let mut scoped = catalog(current);
        scoped.harnesses[0].harness = serde_json::from_value(json!({
            "id":"opencode","auth":{"activeAccountId":"other"}
        }))
        .unwrap();
        assert!(
            ComposerConfig::resolve_draft(
                &base,
                Some(&scoped),
                &picked(&base),
                &mut BTreeMap::new()
            )
            .is_none()
        );
    }
}

#[test]
fn only_unambiguous_choices_and_a_repeated_default_can_be_staged() {
    let base = catalog(DEFAULT);
    let can_stage = |inspection: &Catalog| {
        ComposerConfig::resolve_draft(
            &base,
            Some(inspection),
            &picked(&base),
            &mut BTreeMap::new(),
        )
        .is_some()
    };
    let mut result = catalog(DEFAULT);
    let duplicate = result.harnesses[0].clone();
    result.harnesses.push(duplicate);
    assert!(!can_stage(&result));
    let mut result = catalog(DEFAULT);
    result.harnesses[0].config_options[0].options.pop();
    assert!(!can_stage(&result));
    let mut result = catalog(DEFAULT);
    let repeated = result.harnesses[0].config_options[0].options[1].clone();
    result.harnesses[0].config_options[0].options.push(repeated);
    assert!(!can_stage(&result));
    let mut result = catalog("another");
    let alternative = serde_json::from_value(json!({"name":"Other","value":"another"})).unwrap();
    result.harnesses[0].config_options[0]
        .options
        .push(alternative);
    assert!(!can_stage(&result));
}

#[test]
fn other_harnesses_still_require_confirmed_scoped_settings() {
    let mut base = catalog(DEFAULT);
    base.harnesses[0].harness.id = "codex".into();
    let model = base.find(&("codex".into(), PICK.into())).unwrap();
    assert!(
        ComposerConfig::resolve_draft(&base, Some(&base), &model, &mut BTreeMap::new()).is_none()
    );
}

#[test]
fn before_model_uses_only_verified_harness_modes_and_goal_capability() {
    use crate::model_picker::PickerEvent;
    let mut catalog: Catalog = serde_json::from_value(json!({"harnesses":[{
        "harness":{"id":"studio","enabled":true},
        "supportsGoals": true,
        "modes":{"currentModeId":"build","availableModes":[
            {"id":"build","name":"Build"},{"id":"plan","name":"Plan","canonicalId":"plan"}
        ]},
        "configOptions":[
            {"id":"model","name":"Model","currentValue":"automatic",
             "options":[{"name":"Auto","value":"automatic"}]},
            {"id":"effort","name":"Reasoning","category":"thought_level","currentValue":"low",
             "options":[{"name":"Low","value":"low"},{"name":"Persistent","value":"persistent"}]}
        ]
    }]}))
    .unwrap();
    let mut prepared = ComposerConfig::before_model(&catalog, "studio", &BTreeMap::new()).unwrap();
    assert!(prepared.options().is_empty());
    assert!(prepared.supports_goals());
    assert!(matches!(prepared.plan(), Some((false, PickerEvent::Mode(id))) if id == "plan"));
    assert!(prepared.set_mode("plan"));
    assert_eq!(prepared.mode_title(), Some("Plan"));
    assert!(matches!(prepared.plan(), Some((true, PickerEvent::Mode(id))) if id == "build"));
    assert!(ComposerConfig::before_model(&catalog, "missing", &BTreeMap::new()).is_none());
    catalog.harnesses[0].inspection_failed = true;
    assert!(ComposerConfig::before_model(&catalog, "studio", &BTreeMap::new()).is_none());
}

#[test]
fn before_model_supports_config_backed_plan_without_applying_unrelated_settings() {
    use crate::model_picker::PickerEvent;
    let catalog: Catalog = serde_json::from_value(json!({"harnesses":[{
        "harness":{"id":"agent","enabled":true},
        "configOptions":[{"id":"access","category":"mode","name":"Mode","currentValue":"default",
            "options":[{"name":"Plan","value":"plan"},{"name":"Full Access","value":"full"}]}]
    }]}))
    .unwrap();
    let saved = BTreeMap::from([
        ("access".into(), "plan".into()),
        ("effort".into(), "high".into()),
    ]);
    let prepared = ComposerConfig::before_model(&catalog, "agent", &saved).unwrap();
    assert!(!prepared.supports_goals());
    assert_eq!(prepared.options().len(), 1);
    assert!(
        matches!(prepared.plan(), Some((true, PickerEvent::Setting {id,value})) if id == "access" && value == "full")
    );
}
