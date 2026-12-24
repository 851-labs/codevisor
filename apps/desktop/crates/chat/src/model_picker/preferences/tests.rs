use super::{storage::Command, *};
use std::fs;

fn key(harness: &str, value: &str) -> ModelKey {
    ModelKey {
        harness: harness.into(),
        value: value.into(),
    }
}

fn open(
    dir: &Path,
) -> (
    ModelPreferences,
    oneshot::Receiver<Saved>,
    tokio::task::JoinHandle<()>,
) {
    let (tx, rx) = mpsc::unbounded_channel();
    let (ready, loaded) = oneshot::channel();
    let writer = tokio::spawn(storage::run(dir.to_owned(), rx, ready));
    let prefs = ModelPreferences {
        writer: Some(tx),
        pending: Some(Loading::default()),
        ..Default::default()
    };
    (prefs, loaded, writer)
}

async fn flush(prefs: &ModelPreferences) -> bool {
    let (tx, rx) = oneshot::channel();
    prefs
        .writer
        .as_ref()
        .unwrap()
        .send(Command::Flush(tx))
        .unwrap();
    rx.await.unwrap()
}

#[tokio::test]
async fn changes_during_load_preserve_existing_favorites_and_persist_per_model_settings()
-> anyhow::Result<()> {
    let profile = tempfile::tempdir()?;
    let path = profile.path().join("model-picker.json");
    fs::write(
        &path,
        r#"{"composer.favoriteModels":[{"harnessID":"one","modelValue":"shared"}]}"#,
    )?;
    let (mut prefs, loaded, writer) = open(profile.path());
    let one = key("one", "shared");
    let two = key("two", "shared");
    prefs.edit(Edit::Favorite(one.clone(), true));
    prefs.edit(Edit::Favorite(two.clone(), true));
    prefs.edit(Edit::Setting(one.clone(), "effort".into(), "high".into()));
    prefs.edit(Edit::Setting(two.clone(), "effort".into(), "low".into()));
    prefs.loaded(loaded.await?);
    assert_eq!(prefs.saved.favorites, [one.clone(), two.clone()]);
    prefs.edit(Edit::Favorite(one, false));
    prefs.edit(Edit::Recent(two.clone()));
    assert!(flush(&prefs).await);
    drop(prefs);
    writer.await?;

    let (mut prefs, loaded, writer) = open(profile.path());
    prefs.loaded(loaded.await?);
    assert_eq!(prefs.saved.favorites, std::slice::from_ref(&two));
    assert_eq!(prefs.saved.recent, [two]);
    assert_eq!(prefs.saved.settings["one"]["shared"]["effort"], "high");
    assert_eq!(prefs.saved.settings["two"]["shared"]["effort"], "low");
    prefs.edit(Edit::Reset);
    assert!(flush(&prefs).await);
    assert!(!path.try_exists()?);
    drop(prefs);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn malformed_preferences_are_preserved_until_an_explicit_reset() -> anyhow::Result<()> {
    let profile = tempfile::tempdir()?;
    let path = profile.path().join("model-picker.json");
    fs::write(&path, "{partial")?;
    let (mut prefs, loaded, writer) = open(profile.path());
    prefs.loaded(loaded.await?);
    prefs.edit(Edit::Recent(key("studio", "new")));
    assert!(!flush(&prefs).await);
    assert_eq!(fs::read_to_string(&path)?, "{partial");
    prefs.edit(Edit::Reset);
    assert!(flush(&prefs).await);
    assert!(!path.try_exists()?);
    drop(prefs);
    writer.await?;
    Ok(())
}

#[test]
fn recent_models_are_most_recent_first_bounded_and_distinct_across_harnesses() {
    let mut prefs = ModelPreferences::default();
    for name in ["a", "b", "c", "d", "e", "f"] {
        prefs.edit(Edit::Recent(key("one", name)));
    }
    prefs.edit(Edit::Recent(key("two", "d")));
    prefs.edit(Edit::Recent(key("one", "d")));
    assert_eq!(
        prefs.saved.recent,
        [
            key("one", "d"),
            key("two", "d"),
            key("one", "f"),
            key("one", "e"),
            key("one", "c")
        ]
    );
}

#[test]
fn synced_favorites_do_not_reset_recent_models_or_selections() {
    let mut prefs = ModelPreferences::default();
    prefs.edit(Edit::Recent(key("tool", "one")));
    prefs.edit(Edit::Setting(
        key("tool", "one"),
        "reasoning".into(),
        "high".into(),
    ));
    let previous = prefs.saved.clone();
    let incoming = serde_json::json!([{"harnessID":"tool","modelValue":"two"}]);
    assert!(prefs.set_favorites(incoming.clone()));
    assert_eq!(prefs.favorites(), Some(incoming.clone()));
    assert!(!prefs.set_favorites(incoming));
    assert!(!prefs.set_favorites(serde_json::json!(["bad"])));
    assert_eq!(prefs.saved.favorites, [key("tool", "two")]);
    assert!(prefs.set_favorites(serde_json::json!([])));
    assert_eq!(prefs.saved, previous);
}
