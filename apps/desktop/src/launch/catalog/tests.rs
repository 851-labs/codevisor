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

fn prepared_catalog() -> super::Catalog {
    serde_json::from_value(serde_json::json!({"harnesses":[
        {"harness":{"id":"unavailable","enabled":false}},
        {"harness":{"id":"studio","enabled":true},"supportsGoals":true,
            "configOptions":[
                {"id":"model","name":"Model","currentValue":"standard","options":[{"name":"Standard","value":"standard"}]},
                {"id":"access","category":"mode","name":"Mode","currentValue":"build","options":[
                    {"name":"Plan","value":"plan"},{"name":"Build","value":"build"}]}
            ]},
        {"harness":{"id":"other","enabled":true}}
    ]})).unwrap()
}

#[tokio::test]
async fn saved_plan_prepares_its_own_harness_without_choosing_a_model() -> anyhow::Result<()> {
    use crate::{drafts::Drafts, profile::ServerState};
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    {
        let restore = |state: &ServerState| {
            super::ActiveDraft::restore(
                "host".into(),
                "host".into(),
                store.clone(),
                state,
                None,
                None,
            )
            .0
        };
        let catalog = prepared_catalog();
        let mut draft = restore(&ServerState::default());
        let prepared = ModelSelection::prepare(&catalog, &draft, false);
        assert_eq!(prepared.harness(), Some("studio"));
        assert!(prepared.config().unwrap().supports_goals());
        assert!(!prepared.ready());
        assert!(prepared.model().is_none());
        draft.parameters.insert("access".into(), "plan".into());
        prepared.remember_prepared(&mut draft);
        draft.save("Follow the plan");
        let restored = restore(&ServerState {
            preferred_model: Some(("other".into(), String::new())),
            ..Default::default()
        });
        let prepared = ModelSelection::prepare(&catalog, &restored, false);
        assert_eq!(prepared.harness(), Some("studio"));
        assert!(matches!(prepared.config().unwrap().plan(), Some((true, _))));
        let same = catalog.current_model("studio").unwrap();
        let other = catalog.current_model("other").unwrap();
        let requested =
            |model: &Model| prepared.requested_settings(&restored, model, BTreeMap::new());
        assert_eq!(requested(&same)["access"], "plan");
        assert!(requested(&other).is_empty());
        let controls = prepared
            .default_for_send(&catalog, &restored, false)
            .unwrap();
        assert_eq!(controls.model(), Some(&same));
        assert!(matches!(controls.config().unwrap().plan(), Some((true, _))));
        let chat = prepared.opening_chat(&restored, "Follow the plan".into());
        assert_eq!(chat.harness, "studio");
        assert_eq!(
            chat.settings,
            BTreeMap::from([("access".into(), "plan".into())])
        );
    }
    drop(store);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn interrupted_send_without_a_model_keeps_the_original_harness_after_restart()
-> anyhow::Result<()> {
    use crate::{drafts::Drafts, profile::ServerState};
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let (mut draft, _) = super::ActiveDraft::restore(
        "host".into(),
        "host".into(),
        store,
        &ServerState::default(),
        None,
        None,
    );
    let selection = ModelSelection::prepare(&prepared_catalog(), &draft, false);
    draft.identity.begin();
    selection.remember_prepared(&mut draft);
    draft.save("First message");
    let identity = draft.identity.clone();
    draft.store.checkpoint().await?;
    drop(draft);
    writer.await?;

    let (store, writer) = Drafts::load(temp.path())?;
    let (restored, text) = super::ActiveDraft::restore(
        "host".into(),
        "host".into(),
        store,
        &ServerState {
            preferred_model: Some(("other".into(), String::new())),
            ..Default::default()
        },
        None,
        None,
    );
    assert_eq!(text, "First message");
    assert!(restored.identity == identity);
    assert_eq!(restored.harness(), Some("studio"));
    assert!(restored.preferred.is_none());
    let catalog = prepared_catalog();
    let retry = ModelSelection::prepare(&catalog, &restored, false);
    let controls = retry.default_for_send(&catalog, &restored, false).unwrap();
    assert_eq!(controls.model().unwrap().value, "standard");
    let chat = retry.opening_chat(&restored, text);
    assert!(chat.ids == identity);
    assert!(chat.settings.is_empty());
    assert_eq!(chat.harness, "studio");
    drop(restored);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn prepared_commands_respect_removed_goals_runners_and_missing_model_picks()
-> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = crate::drafts::Drafts::load(temp.path())?;
    let (mut draft, _) = super::ActiveDraft::restore(
        "host".into(),
        "host".into(),
        store.clone(),
        &Default::default(),
        None,
        None,
    );
    let catalog = prepared_catalog();
    let prepared = ModelSelection::prepare(&catalog, &draft, false);
    draft.goal = true;
    assert!(prepared.default_for_send(&catalog, &draft, false).is_none());
    prepared.remember_prepared(&mut draft);
    assert_eq!(draft.harness(), Some("studio"));
    draft.goal = false;
    assert!(prepared.default_for_send(&catalog, &draft, true).is_none());
    prepared.remember_prepared(&mut draft);
    assert_eq!(draft.harness(), None);
    assert!(
        ModelSelection::prepare(&catalog, &draft, true)
            .config()
            .is_none()
    );
    draft.preferred = Some(("studio".into(), "gone".into()));
    assert!(prepared.default_for_send(&catalog, &draft, false).is_none());
    assert!(
        ModelSelection::prepare(&catalog, &draft, false)
            .config()
            .is_none()
    );
    drop((store, draft));
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn a_missing_default_or_stale_plan_cannot_turn_into_a_different_choice() -> anyhow::Result<()>
{
    let temp = tempfile::tempdir()?;
    let (store, writer) = crate::drafts::Drafts::load(temp.path())?;
    let (mut draft, _) = super::ActiveDraft::restore(
        "host".into(),
        "host".into(),
        store,
        &Default::default(),
        None,
        None,
    );
    for value in ["", "retired"] {
        let catalog = serde_json::from_value(serde_json::json!({"harnesses":[
            {"harness":{"id":"studio","enabled":true},"configOptions":[
                {"id":"model","name":"Model","currentValue":value,"options":[{"name":"First","value":"first"}]}
            ]},
            {"harness":{"id":"other","enabled":true}}
        ]}))?;
        let selection = ModelSelection::prepare(&catalog, &draft, false);
        assert!(
            selection
                .default_for_send(&catalog, &draft, false)
                .is_none()
        );
    }
    let catalog = prepared_catalog();
    draft.parameters.insert("access".into(), "retired".into());
    let selection = ModelSelection::prepare(&catalog, &draft, false);
    assert!(
        selection
            .default_for_send(&catalog, &draft, false)
            .is_none()
    );
    draft.parameters.clear();
    draft.mode = Some("retired".into());
    let selection = ModelSelection::prepare(&catalog, &draft, false);
    assert!(
        selection
            .default_for_send(&catalog, &draft, false)
            .is_none()
    );
    drop(draft);
    writer.await?;
    Ok(())
}
