use super::Opening;
use crate::{
    drafts::Drafts,
    launch::{ActiveDraft, LaunchDraft, Origin, Target, files::StagedFile},
    profile::ServerState,
};
use desktop_core::Client;
use uuid::Uuid;

fn file(id: u128) -> StagedFile {
    StagedFile {
        id: Uuid::from_u128(id),
        name: "same.txt".into(),
    }
}

fn start() -> LaunchDraft {
    let mut draft = LaunchDraft::default();
    draft.identity.begin();
    draft.text = "Opening".into();
    draft.files.push(file(1));
    draft.expected_files = Some(3);
    draft
}

#[test]
fn all_copies_are_required_and_only_the_follow_up_can_change() {
    let original = start();
    let mut saved = original.clone();
    assert!(!Opening::complete(&original, saved.clone()));
    saved.files.push(file(2));
    assert!(!Opening::complete(&original, saved.clone()));
    saved.files.push(file(3));
    saved.next.files.push(file(4));
    assert!(Opening::complete(&original, saved.clone()));
    for invalid in [
        vec![file(2), file(1), file(3)],
        vec![file(1), file(2), file(2)],
        vec![file(1), file(1), file(3)],
        vec![file(1), file(2), file(3), file(4)],
    ] {
        let mut changed = saved.clone();
        changed.files = invalid;
        assert!(!Opening::complete(&original, changed));
    }
    let mut changed = saved.clone();
    changed.text.push('!');
    assert!(!Opening::complete(&original, changed));
    let mut changed = saved.clone();
    changed.identity = Default::default();
    assert!(!Opening::complete(&original, changed));
    saved.expected_files = None;
    assert!(!Opening::complete(&original, saved));
}

#[tokio::test]
async fn attachment_only_opening_is_bound_to_its_slot_and_connection_until_ready()
-> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(dir.path())?;
    let client = Client::new("https://example.invalid", None)?;
    let second = Client::new("https://example.invalid", None)?;
    let (mut active, _) = ActiveDraft::restore(
        "host".into(),
        "host".into(),
        store.clone(),
        &ServerState::default(),
        None,
        None,
    );
    active.identity.begin();
    active.expected_files = Some(1);
    active.save("");
    let id = active.detach("scope").unwrap();
    let pending = Opening::capture(&active, client.connection_id()).unwrap();
    assert!(!pending.matches(&active, client.connection_id()));
    active.files.push(file(5));
    active.save("");
    assert!(pending.matches(&active, client.connection_id()));
    assert!(!pending.matches(&active, second.connection_id()));
    active.machine = "elsewhere".into();
    assert!(!pending.matches(&active, client.connection_id()));
    active.machine = "host".into();
    active.slot.as_mut().unwrap().id = Uuid::new_v4();
    assert!(!pending.matches(&active, client.connection_id()));
    active.slot.as_mut().unwrap().id = id;
    active.finish();
    assert!(!pending.matches(&active, client.connection_id()));
    drop((active, store));
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn interrupted_copy_remembers_the_expected_count_without_a_source_path() -> anyhow::Result<()>
{
    let dir = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(dir.path())?;
    let (mut active, _) = ActiveDraft::restore(
        "host".into(),
        "host".into(),
        store.clone(),
        &ServerState::default(),
        None,
        None,
    );
    active.identity.begin();
    active.expected_files = Some(2);
    active.files.push(file(6));
    active.save("Review");
    let slot = active.detach("scope").unwrap();
    drop((active, store));
    writer.await?;
    let (store, writer) = Drafts::load(dir.path())?;
    let saved = store.pending_launch("host", "scope", slot).unwrap();
    assert_eq!(saved.expected_files, Some(2));
    assert!(!serde_json::to_string(&saved)?.contains(dir.path().to_str().unwrap()));
    let (mut restored, text) = ActiveDraft::restore(
        "host".into(),
        "host".into(),
        store.clone(),
        &ServerState::default(),
        Origin::resume("scope".into(), slot, saved),
        None,
    );
    assert_eq!(text, "Review");
    assert_eq!(restored.files, vec![file(6)]);
    assert!(matches!(restored.target, Target::Scratch));
    assert_eq!(restored.expected_files, Some(2));
    assert!(restored.missing_files(None));
    assert!(restored.missing_files(Some(1)));
    assert!(!restored.missing_files(Some(2)));
    restored.files.push(file(7));
    assert!(!restored.missing_files(None));
    restored.files.pop();
    restored.expected_files = None;
    assert!(!restored.missing_files(None));
    restored.save(&text);
    assert!(!serde_json::to_string(&restored.saved().unwrap())?.contains("expected_files"));
    drop((restored, store));
    writer.await?;
    Ok(())
}
