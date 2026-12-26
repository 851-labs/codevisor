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
