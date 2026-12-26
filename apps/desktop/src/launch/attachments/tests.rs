use super::*;
use crate::{drafts::Drafts, profile::ServerState};
use gpui::{ExternalPaths, Image};
use uuid::Uuid;

#[tokio::test]
async fn mixed_copies_keep_good_files_in_order_and_identify_only_the_rejected_source()
-> anyhow::Result<()> {
    let input = tempfile::tempdir()?;
    let profile = tempfile::tempdir()?;
    let root = profile.path().join("attachments");
    let names = ["one.txt", "oversized.bin", "missing.txt", "two.txt"];
    for name in [names[0], names[3]] {
        std::fs::write(input.path().join(name), name)?;
    }
    std::fs::File::create(input.path().join(names[1]))?.set_len(501 * 1024 * 1024)?;
    let mut attachments = Attachments::default();
    attachments.enqueue(names.map(|name| Source::File(input.path().join(name))));
    assert_eq!(attachments.slots(0), LIMIT - 4);
    let mut good = Vec::new();
    let mut errors = Vec::new();
    while let Some(job) = attachments.queued.pop_front() {
        match job.prepare(root.clone()).await {
            Ok(pending) => {
                let mut files = pending.files()?;
                assert_eq!(files.len(), 1);
                good.push(files.remove(0).name);
                pending.keep();
            }
            Err(error) => errors.push(error.to_string()),
        }
    }
    assert_eq!(good, ["one.txt", "two.txt"]);
    assert_eq!(errors.len(), 2);
    assert!(errors[0].contains(names[1]) && errors[0].contains("500 MB"));
    assert!(errors[1].contains(names[2]));
    assert!(
        !errors
            .iter()
            .any(|e| e.contains(input.path().to_str().unwrap()))
    );
    assert_eq!(std::fs::read_dir(root)?.count(), 2);
    Ok(())
}

#[test]
fn cancelling_a_loading_item_cannot_remove_another_choice_with_the_same_name() {
    let mut attachments = Attachments::default();
    attachments.enqueue([Source::File("a.txt".into()), Source::File("a.txt".into())]);
    let first = attachments.queued.pop_front().unwrap().ticket;
    let second = attachments.queued.front().unwrap().ticket.clone();
    assert_ne!(first.id, second.id);
    attachments.staging = Some(Copying {
        field: Field::Opening,
        ticket: first.clone(),
        _task: Task::ready(()),
    });
    assert!(attachments.is_copying(first.id));
    assert!(attachments.cancel_copy(second.id));
    assert!(!attachments.cancel_copy(second.id));
    assert!(attachments.is_copying(first.id));
    assert!(attachments.cancel_copy(first.id));
    assert!(!attachments.is_copying(first.id));
    assert_eq!(attachments.slots(0), LIMIT);
}

#[test]
fn abandoning_a_copy_wait_cannot_consume_a_new_submission() {
    let mut state = Attachments::default();
    assert!(state.wait_for_opening().is_none());
    state.staging = Some(Copying {
        field: Field::Opening,
        ticket: copying::Ticket::new(&Source::File("ready.txt".into())),
        _task: Task::ready(()),
    });
    let (a, mut first) = state.wait_for_opening().unwrap();
    let (b, mut second) = state.wait_for_opening().unwrap();
    assert_ne!(a, b);
    use tokio::sync::oneshot::error::TryRecvError;
    assert_eq!(first.try_recv(), Err(TryRecvError::Closed));
    assert!(!state.cancel_opening(a));
    assert_eq!(state.opening, Some(b));
    assert!(state.cancel_opening(b));
    assert!(state.opening.is_none());
    assert_eq!(second.try_recv(), Err(TryRecvError::Closed));
}

#[test]
fn first_message_copies_leave_follow_up_recall_and_queueing_available() {
    let mut state = Attachments::default();
    assert!(!state.follow_up_pending());
    state.staging = Some(Copying {
        field: Field::Opening,
        ticket: copying::Ticket::new(&Source::File("first.txt".into())),
        _task: Task::ready(()),
    });
    let (id, _wait) = state.wait_for_opening().unwrap();
    assert!(state.pending());
    assert!(!state.follow_up_pending());
    state.picking = true;
    assert!(state.follow_up_pending());
    state.picking = false;
    assert!(state.cancel_opening(id));
    state.staging.as_mut().unwrap().field = Field::FollowUp;
    assert!(state.follow_up_pending());
}

#[test]
fn only_opening_copies_can_defer_a_send_and_picker_or_copy_errors_hold_it() {
    let mut state = Attachments::default();
    assert_eq!(state.opening_copies(), None);
    state.staging = Some(Copying {
        field: Field::Opening,
        ticket: copying::Ticket::new(&Source::File("ready.txt".into())),
        _task: Task::ready(()),
    });
    state.enqueue([Source::File("second.txt".into())]);
    assert_eq!(state.opening_copies(), Some(2));
    assert_eq!(
        state.opening_names().collect::<Vec<_>>(),
        ["ready.txt", "second.txt"]
    );
    state.picking = true;
    assert_eq!(state.opening_copies(), None);
    state.picking = false;
    state.error = Some("File rejected".into());
    assert_eq!(state.opening_copies(), None);
    state.error = None;
    state.staging.as_mut().unwrap().field = Field::FollowUp;
    assert_eq!(state.opening_copies(), None);
    assert!(state.opening_names().next().is_none());
}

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
    attachments.enqueue([
        Source::NamedImage("marked.png".into(), Arc::new(Image::empty())),
        Source::File("other.txt".into()),
    ]);
    assert!(!attachments.fits(LIMIT - 1, 1));
    attachments.staging = Some(Copying {
        field: Field::Opening,
        _task: Task::ready(()),
        ticket: copying::Ticket::new(&Source::File("stage.txt".into())),
    });
    assert!(!attachments.fits(LIMIT - 3, 1));
    assert!(attachments.fits(LIMIT - 4, 1));
    attachments.staging = None;
    assert!(attachments.fits(LIMIT - 3, 1));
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
    state.staging = Some(Copying {
        field: Field::FollowUp,
        _task: Task::ready(()),
        ticket: copying::Ticket::new(&Source::File("waiting.txt".into())),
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
