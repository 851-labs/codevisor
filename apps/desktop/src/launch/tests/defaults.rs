use super::{Drafts, LaunchDraft, json, restore};

fn key(value: &str) -> (String, String) {
    ("studio".into(), value.into())
}

#[tokio::test]
async fn untouched_home_replaces_automatic_settings_even_for_the_same_model() -> anyhow::Result<()>
{
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    {
        let (mut home, _) = restore(&store, "build", None);
        home.preferred = Some(key("small"));
        home.parameters.insert("reasoning".into(), "low".into());
        home.save("");
        let (mut restored, _) = restore(&store, "build", None);
        assert!(restored.inherit_model(&key("small"), ""));
        assert!(restored.parameters.is_empty());
        assert!(restored.inherit_model(&key("large"), ""));
        assert_eq!(restored.target.selection().unwrap().id, "repo");
        let (home, _) = restore(&store, "build", None);
        assert_eq!(home.preferred, Some(key("large")));
        assert!(home.parameters.is_empty());
    }
    drop(store);
    writer.await?;
    Ok(())
}

fn destination_catalog() -> super::Catalog {
    serde_json::from_value(json!({"harnesses":[
        {"harness":{"id":"studio","enabled":true},"configOptions":[
            {"id":"model","name":"Model","currentValue":"large",
             "options":[{"name":"Large","value":"large"}]}]}
    ]}))
    .unwrap()
}

#[tokio::test]
async fn moved_draft_uses_the_destinations_choice_once_when_the_harness_is_absent()
-> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    {
        let (mut draft, _) = restore(&store, "local", None);
        let previous = ("absent".into(), "small".into());
        draft.preferred = Some(previous.clone());
        draft.parameters.insert("effort".into(), "high".into());
        draft.keep_model();
        let preferred = key("large");
        let catalog = destination_catalog();
        assert!(!draft.resolve_machine_default(&catalog, Some(&preferred)));
        draft.machine_changed();
        draft.save("still my prompt");
        let (mut moved, text) = restore(&store, "local", None);
        assert_eq!(text, "still my prompt");
        assert!(moved.resolve_machine_default(&catalog, Some(&preferred)));
        assert_eq!(moved.preferred, Some(preferred));
        assert!(moved.parameters.is_empty());
        moved.preferred = Some(previous);
        assert!(!moved.resolve_machine_default(&catalog, Some(&key("large"))));
    }
    drop(store);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn unavailable_models_and_explicit_actions_do_not_get_silently_replaced() -> anyhow::Result<()>
{
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let catalog = destination_catalog();
    for action in [
        "missing model",
        "chosen",
        "sending",
        "mode",
        "no preference",
        "goal",
    ] {
        let (mut draft, _) = restore(&store, "local", None);
        let old = if action == "missing model" {
            key("retired")
        } else {
            ("source".into(), "old".into())
        };
        draft.preferred = Some(old.clone());
        draft.parameters.insert("effort".into(), "low".into());
        draft.machine_changed();
        match action {
            "chosen" => draft.keep_model(),
            "sending" => draft.identity.begin(),
            "mode" => draft.mode = Some("plan".into()),
            "goal" => draft.goal = true,
            _ => {}
        }
        let preferred = key("large");
        let destination = (action != "no preference").then_some(&preferred);
        assert!(
            !draft.resolve_machine_default(&catalog, destination),
            "{action}"
        );
        assert_eq!(draft.preferred, Some(old));
        assert_eq!(draft.parameters["effort"], "low");
    }
    drop(store);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn manual_model_and_legacy_choices_survive_another_composers_picks() -> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    {
        let (mut home, _) = restore(&store, "fresh", None);
        home.preferred = Some(key("chosen"));
        home.keep_model();
        home.save("");
        let legacy: LaunchDraft = serde_json::from_value(json!({
            "model":["studio","chosen"],"parameters":{"reasoning":"high"}
        }))?;
        store.save_launcher("legacy", None, Some(legacy));
        for machine in ["fresh", "legacy"] {
            let (mut restored, _) = restore(&store, machine, None);
            assert!(!restored.inherit_model(&key("other"), ""));
            assert_eq!(restored.preferred, Some(key("chosen")));
        }
    }
    drop(store);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn edited_or_sending_composers_do_not_inherit_new_defaults() -> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    {
        let (mut home, _) = restore(&store, "local", None);
        home.preferred = Some(key("original"));
        home.parameters.insert("effort".into(), "high".into());
        assert!(!home.inherit_model(&key("next"), "  "));
        home.goal = true;
        assert!(!home.inherit_model(&key("next"), ""));
        home.goal = false;
        home.mode = Some("plan".into());
        assert!(!home.inherit_model(&key("next"), ""));
        home.mode = None;
        home.identity.begin();
        assert!(!home.inherit_model(&key("next"), ""));
        assert_eq!(home.preferred, Some(key("original")));
        assert_eq!(home.parameters["effort"], "high");
    }
    drop(store);
    writer.await?;
    Ok(())
}
