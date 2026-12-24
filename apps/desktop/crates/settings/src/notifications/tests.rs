use super::*;
use sounds::{Alert, add_copy, forget_sound};
use std::fs;

const WAV: &[u8] = b"RIFF\x26\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x02\0\0\0\0\0";

#[test]
fn test_feedback_only_blames_permissions_when_the_system_reports_a_denial() {
    use NotificationAuthorization::*;
    for (delivered, permission, message) in [
        (true, Authorized, "Test sent"),
        (false, Denied, "Notifications are off in System Settings"),
        (false, Authorized, "Couldn’t send the test notification"),
        (false, Unavailable, "Couldn’t send the test notification"),
    ] {
        let state = NotificationState {
            permission: authorization::Permission::Known(permission),
            test: NotificationTest::Result {
                delivered,
                _timer: Task::ready(()),
            },
            ..Default::default()
        };
        assert_eq!(state.test_message(), Some(message));
    }
}

#[test]
fn validates_the_pcm_layout_and_chunk_boundaries_before_accepting_a_wave_file() {
    for (offset, value) in [
        (4, 37),
        (16, 15),
        (20, 3),
        (22, 0),
        (28, 0),
        (32, 4),
        (34, 12),
        (40, 3),
    ] {
        let mut invalid = WAV.to_vec();
        invalid[offset] = value;
        assert!(wave::validate(&invalid).is_err(), "bad field at {offset}");
    }
    let mut empty = WAV[..44].to_vec();
    empty[4] = 36;
    empty[40] = 0;
    assert_eq!(wave::validate(&empty).unwrap_err().to_string(), wave::EMPTY);
    let mut extra = WAV.to_vec();
    extra.splice(12..12, *b"JUNK\x01\0\0\0x\0");
    extra[4] += 10;
    wave::validate(&extra).unwrap();
}

#[test]
fn menu_import_only_changes_the_target_and_list_import_only_adds_a_choice() {
    let mut p: SettingsPreferences = serde_json::from_value(json!({
        "customSounds": ["legacy.wav"],
        "chatFinishedSoundPath": "legacy.wav",
        "actionRequiredSoundPath": "other.wav"
    }))
    .unwrap();
    assert_eq!(add_copy(&mut p, "list.wav".into(), None), None);
    assert_eq!(p.chat_finished_sound_path, "legacy.wav");
    assert_eq!(p.action_required_sound_path, "other.wav");
    assert_eq!(
        add_copy(&mut p, "action.wav".into(), Some(Alert::ActionRequired)).as_deref(),
        Some("other.wav")
    );
    assert_eq!(p.chat_finished_sound_path, "legacy.wav");
    assert_eq!(
        add_copy(&mut p, "finished.wav".into(), Some(Alert::Finished)).as_deref(),
        Some("legacy.wav")
    );
    let saved = serde_json::to_value(p).unwrap();
    assert_eq!(saved["chatFinishedSoundPath"], "finished.wav");
    assert_eq!(saved["actionRequiredSoundPath"], "action.wav");
    assert_eq!(
        saved["customSounds"],
        json!(["legacy.wav", "list.wav", "action.wav", "finished.wav"])
    );
}

#[test]
fn removal_resets_only_affected_sounds() {
    for action in ["one.wav", "two.wav"] {
        let mut prefs = SettingsPreferences {
            custom_sounds: vec!["one.wav".into(), "two.wav".into(), "one.wav".into()],
            chat_finished_sound_path: "one.wav".into(),
            action_required_sound_path: action.into(),
            ..Default::default()
        };
        forget_sound(&mut prefs, "one.wav");
        let expected = if action == "one.wav" {
            default_sound()
        } else {
            action
        };
        assert_eq!(prefs.chat_finished_sound_path, default_sound());
        assert_eq!(prefs.action_required_sound_path, expected);
        assert_eq!(prefs.custom_sounds, ["two.wav"]);
    }
}

#[tokio::test]
async fn imports_independent_copies_and_removal_preserves_the_source_and_siblings() -> Result<()> {
    let profile = tempfile::tempdir()?;
    let store = SoundStore::new(profile.path());
    let source = profile.path().join("Quiet Bell.WAV");
    fs::write(&source, WAV)?;
    let first = store.import(source.clone()).await?;
    let second = store.import(source.clone()).await?;
    assert_eq!(store::name(Path::new(&first)), "Quiet Bell");
    assert_eq!(store::name(Path::new(&second)), "Quiet Bell 2");
    assert!(Path::new(&first).starts_with(profile.path().join("notification-sounds")));
    fs::write(&source, b"changed after import")?;
    assert_eq!(fs::read(&first)?, WAV);
    store.remove(first.clone()).await?;
    assert!(!Path::new(&first).exists());
    store.remove(first).await?;
    store.remove(source.to_str().unwrap().into()).await?;
    assert_eq!(fs::read(source)?, b"changed after import");
    assert_eq!(fs::read(second)?, WAV);
    Ok(())
}

#[tokio::test]
async fn rejects_empty_invalid_and_oversized_sources_before_creating_copies() -> Result<()> {
    let profile = tempfile::tempdir()?;
    let store = SoundStore::new(profile.path());
    let source = profile.path().join("Fake.wav");
    for (bytes, message) in [
        (&b""[..], wave::EMPTY),
        (&b"not audio"[..], wave::INVALID),
        (&WAV[..WAV.len() - 1], wave::INVALID),
    ] {
        fs::write(&source, bytes)?;
        let error = store.import(source.clone()).await.unwrap_err();
        assert_eq!(store::import_failure(&error), message);
    }
    fs::File::create(&source)?.set_len(16 * 1024 * 1024 + 1)?;
    let too_large = store.import(source).await.unwrap_err();
    assert!(store::import_failure(&too_large).contains("16 MB"));
    let directory = profile.path().join("directory.wav");
    fs::create_dir(&directory)?;
    let error = store.import(directory).await.unwrap_err();
    assert_eq!(store::import_failure(&error), wave::INVALID);
    assert!(!profile.path().join("notification-sounds").exists());
    Ok(())
}

#[tokio::test]
async fn reset_invalidates_outstanding_imports_and_clears_only_intact_profile_copies() -> Result<()>
{
    let profile = tempfile::tempdir()?;
    let mut store = SoundStore::new(profile.path());
    let source = profile.path().join("Ping.wav");
    fs::write(&source, WAV)?;
    let owned = store.import(source.clone()).await?;
    let replaced = store.import(source.clone()).await?;
    let foreign = Path::new(&owned).with_file_name("foreign.wav");
    fs::write(&replaced, b"unrelated replacement")?;
    fs::write(&foreign, WAV)?;

    let outstanding = store.clone();
    let reset = store.reset();
    assert!(!outstanding.active());
    reset.await?;
    assert!(outstanding.import(source.clone()).await.is_err());
    assert!(!Path::new(&owned).exists());
    assert_eq!(fs::read(replaced)?, b"unrelated replacement");
    assert_eq!(fs::read(foreign)?, WAV);
    assert_eq!(fs::read(&source)?, WAV);
    let next = store.import(source).await?;
    assert_eq!(fs::read(next)?, WAV);
    Ok(())
}

#[tokio::test]
async fn a_superseded_reset_cannot_clear_new_imports_or_reactivate_an_old_picker() -> Result<()> {
    let profile = tempfile::tempdir()?;
    let mut store = SoundStore::new(profile.path());
    let source = profile.path().join("Ping.wav");
    fs::write(&source, WAV)?;
    let earlier = store.reset();
    let old_picker = store.clone();
    store.reset().await?;
    let imported = store.import(source.clone()).await?;
    earlier.await?;
    assert!(old_picker.import(source).await.is_err());
    assert_eq!(fs::read(imported)?, WAV);
    Ok(())
}

#[tokio::test]
async fn a_saved_path_cannot_delete_a_different_profiles_sound_or_an_unmanaged_file() -> Result<()>
{
    let first = tempfile::tempdir()?;
    let second = tempfile::tempdir()?;
    let store = SoundStore::new(first.path());
    let other = SoundStore::new(second.path());
    let source = first.path().join("Ping.wav");
    fs::write(&source, WAV)?;
    let owned = store.import(source.clone()).await?;
    let nested = Path::new(&owned).parent().unwrap().join("nested");
    fs::create_dir(&nested)?;
    let traversal = nested
        .join("..")
        .join(Path::new(&owned).file_name().unwrap());
    store.remove(traversal.to_str().unwrap().into()).await?;
    other.remove(owned.clone()).await?;
    assert_eq!(fs::read(&owned)?, WAV);
    let unmanaged = Path::new(&owned).with_file_name("original.wav");
    fs::write(&unmanaged, WAV)?;
    store.remove(unmanaged.to_str().unwrap().into()).await?;
    assert_eq!(fs::read(unmanaged)?, WAV);
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn refuses_redirected_storage_and_never_follows_links_during_cleanup() -> Result<()> {
    use std::os::unix::fs::symlink;
    let profile = tempfile::tempdir()?;
    let other = tempfile::tempdir()?;
    let mut store = SoundStore::new(profile.path());
    let source = other.path().join("Ping.wav");
    fs::write(&source, WAV)?;
    let alias = profile.path().join("Link.wav");
    symlink(&source, &alias)?;
    assert!(store.import(alias).await.is_err());
    let directory = profile.path().join("notification-sounds");
    symlink(other.path(), &directory)?;
    assert!(store.import(source.clone()).await.is_err());
    assert!(store.reset().await.is_err());
    assert_eq!(fs::read_dir(other.path())?.count(), 1);
    fs::remove_file(directory)?;
    let owned = store.import(source.clone()).await?;
    fs::remove_file(&owned)?;
    symlink(&source, &owned)?;
    store.remove(owned.clone()).await?;
    store.reset().await?;
    assert!(Path::new(&owned).is_symlink());
    assert_eq!(fs::read(source)?, WAV);
    Ok(())
}
