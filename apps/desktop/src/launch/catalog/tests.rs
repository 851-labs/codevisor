use super::{Model, ModelSelection};
use gpui::Task;
use std::collections::BTreeMap;

fn resolving(explicit: bool) -> ModelSelection {
    ModelSelection::Resolving {
        model: Model {
            harness: "model-provider".into(),
            field: Some("model".into()),
            value: "selected".into(),
            name: "Selected".into(),
        },
        retry: explicit.then(|| BTreeMap::from([("effort".into(), "high".into())])),
        _task: Task::ready(()),
    }
}

#[test]
fn account_changes_preserve_the_users_requested_model_and_exact_options() {
    let mut selection = resolving(true);
    selection.reset();
    selection.reset();
    let ModelSelection::Retry { key, parameters } = selection else {
        panic!("A pending choice should be revalidated");
    };
    assert_eq!(key, ("model-provider".into(), "selected".into()));
    assert_eq!(parameters["effort"], "high");
}

#[test]
fn restoring_an_existing_preference_never_turns_it_into_a_manual_choice() {
    let mut selection = resolving(false);
    selection.reset();
    assert!(matches!(selection, ModelSelection::Empty));
}
