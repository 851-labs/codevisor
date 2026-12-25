use super::*;
use crate::{drafts::Drafts, profile::ServerState};
use gpui::{ExternalPaths, Image};
use uuid::Uuid;

#[test]
fn runner_pastes_leave_text_to_the_editor_and_reject_files_and_images() {
    let text = ClipboardItem::new_string("Keep this prompt".into());
    assert!(clipboard_files(&text, true).unwrap().is_empty());

    let path = PathBuf::from("draft.txt");
    let files = ClipboardItem {
        entries: vec![ClipboardEntry::ExternalPaths(ExternalPaths(
            vec![path.clone()].into(),
        ))],
    };
    assert!(clipboard_files(&files, true).is_err());
    assert!(matches!(
        clipboard_files(&files, false).unwrap().as_slice(),
        [Source::File(file)] if file == &path
    ));

    let mut mixed = text;
    mixed.entries.push(ClipboardEntry::Image(Image::empty()));
    assert!(clipboard_files(&mixed, true).is_err());
    assert!(matches!(
        clipboard_files(&mixed, false).unwrap().as_slice(),
        [Source::Image(_)]
    ));
}

#[test]
fn no_drop_can_fit_after_a_corrupt_or_full_staged_count() {
    let attachments = Attachments::default();
    assert!(!attachments.fits(LIMIT, 1));
    assert!(!attachments.fits(usize::MAX, 1));
}

#[test]
fn annotations_share_slots_with_queued_and_staging_files() {
    let mut attachments = Attachments::default();
    assert!(attachments.fits(LIMIT - 1, 1));
    attachments.queued.push(Source::Annotation(
        "marked.png".into(),
        Arc::new(Image::empty()),
    ));
    assert!(!attachments.fits(LIMIT - 1, 1));
    attachments.staging = Some(Batch {
        field: Field::Opening,
        _task: Task::ready(()),
        count: 2,
    });
    assert!(!attachments.fits(LIMIT - 3, 1));
    assert!(attachments.fits(LIMIT - 4, 1));
    attachments.staging = None;
    assert!(attachments.fits(LIMIT - 2, 1));
}

#[tokio::test]
async fn late_previews_cannot_replace_a_new_chip_or_outlive_their_launcher_or_draft()
-> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (mut store, writer) = Drafts::load(temp.path())?;
    let (mut draft, _) = ActiveDraft::restore(
        "host".into(),
        "host".into(),
        store.clone(),
        &ServerState::default(),
        None,
        None,
    );
    let old = StagedFile {
        id: Uuid::from_u128(7),
        name: "old.txt".into(),
    };
    draft.files.push(old.clone());
    draft.save("first");
    let mut attachments = Attachments::default();
    let owner = attachments.owner(&draft);
    let mut next = Attachments::default();
    next.finish_preview(&owner, &draft, old.clone(), Preview::Unavailable);
    assert!(next.previews.is_empty());

    let current = StagedFile {
        id: old.id,
        name: "current.txt".into(),
    };
    draft.files[0] = current.clone();
    draft.save("second");
    attachments.finish_preview(&owner, &draft, old, Preview::Unavailable);
    assert!(attachments.previews.is_empty());
    attachments.finish_preview(&owner, &draft, current.clone(), Preview::Ready);
    store.clear()?;
    attachments.finish_preview(&owner, &draft, current.clone(), Preview::Unavailable);
    assert!(matches!(
        attachments.preview_for(&draft, &current),
        Some(Preview::Ready)
    ));
    let other = tempfile::tempdir()?;
    let (other_store, other_writer) = Drafts::load(other.path())?;
    draft.store = other_store;
    draft.save("other");
    attachments.finish_preview(&owner, &draft, current.clone(), Preview::Unavailable);
    assert!(attachments.preview_for(&draft, &current).is_none());
    drop((draft, store));
    writer.await?;
    other_writer.await?;
    Ok(())
}

#[test]
fn handoff_is_idle_unless_a_picker_or_a_copy_still_owns_the_composer() {
    use tokio::sync::oneshot::error::TryRecvError;
    let mut state = Attachments::default();
    assert!(state.ready_for_chat().is_none());
    state.picking = true;
    let mut wait = state.ready_for_chat().unwrap();
    state.resume_chat();
    assert_eq!(wait.try_recv(), Err(TryRecvError::Empty));
    state.picking = false;
    state.staging = Some(Batch {
        field: Field::FollowUp,
        _task: Task::ready(()),
        count: 1,
    });
    state.resume_chat();
    assert_eq!(wait.try_recv(), Err(TryRecvError::Empty));
    state.staging = None;
    state.resume_chat();
    assert_eq!(wait.try_recv(), Ok(()));
    assert!(state.ready_for_chat().is_none());
}

#[test]
fn closing_a_pending_picker_cancels_its_deferred_chat_handoff() {
    let mut state = Attachments {
        picking: true,
        ..Default::default()
    };
    let mut idle = state.ready_for_chat().unwrap();
    drop(state);
    assert_eq!(
        idle.try_recv(),
        Err(tokio::sync::oneshot::error::TryRecvError::Closed)
    );
}
