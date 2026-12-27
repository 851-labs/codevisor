use super::*;
use crate::{
    drafts::Drafts,
    launch::attachments::{Copying, Source, copying::Ticket},
    profile::ServerState,
};
use desktop_core::Client;
use gpui::Task;
use uuid::Uuid;

const TEXT: &str = "Check these files";

fn file(id: u128, name: &str) -> StagedFile {
    StagedFile {
        id: Uuid::from_u128(id),
        name: name.into(),
    }
}

async fn pending(
    check: impl FnOnce(&mut Attachments, &mut ActiveDraft, ConnectionId),
) -> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let (mut draft, _) = ActiveDraft::restore(
        "host".into(),
        "host".into(),
        store,
        &ServerState::default(),
        None,
        None,
    );
    draft.identity.begin();
    draft.files = vec![
        file(1, "same.png"),
        file(2, "notes.md"),
        file(3, "same.png"),
    ];
    draft.next.files = vec![file(4, "same.png")];
    draft.save(TEXT);
    draft.detach("scope").unwrap();
    let client = Client::new("https://example.invalid", None)?;
    check(
        &mut Attachments::default(),
        &mut draft,
        client.connection_id(),
    );
    drop(draft);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn opening_gallery_keeps_its_own_order_and_allows_follow_up_changes() -> anyhow::Result<()> {
    pending(|attachments, draft, connection| {
        let opening = Opening::capture(attachments, draft, connection, TEXT.into()).unwrap();
        let first = Item::new(0, &draft.files[0]);
        let last = Item::new(2, &draft.files[2]);
        let follow_up = Item::new(0, &draft.next.files[0]);
        let preview = |draft: &ActiveDraft, item: &Item| {
            opening.gallery(attachments, draft, Some(connection), TEXT, item)
        };
        assert!(preview(draft, &first).is_some());
        assert!(preview(draft, &last).is_some());
        assert!(preview(draft, &follow_up).is_none());
        draft.next.files.push(file(5, "later.pdf"));
        draft.save(TEXT);
        assert!(preview(draft, &last).is_some());
        let refreshed = Opening::capture(attachments, draft, connection, TEXT.into()).unwrap();
        assert_eq!(opening.chip_id(&last), refreshed.chip_id(&last));
        assert_eq!(
            draft.next.files,
            [file(4, "same.png"), file(5, "later.pdf")]
        );

        draft.files.swap(0, 1);
        draft.save(TEXT);
        assert!(preview(draft, &last).is_none());
        draft.files.swap(0, 1);
        draft.files[2].name = "renamed.png".into();
        draft.save(TEXT);
        assert!(preview(draft, &last).is_none());
        draft.files[2] = file(6, "same.png");
        draft.save(TEXT);
        assert!(preview(draft, &last).is_none());
    })
    .await
}

#[tokio::test]
async fn unavailable_opening_file_cannot_fall_back_to_a_follow_up_or_neighbor() -> anyhow::Result<()>
{
    pending(|attachments, draft, connection| {
        draft.files[0].name = "../invalid.png".into();
        draft.save("");
        let opening = Opening::capture(attachments, draft, connection, String::new()).unwrap();
        let preview = |index| {
            let item = Item::new(index, &draft.files[index]);
            opening.gallery(attachments, draft, Some(connection), "", &item)
        };
        assert!(preview(0).is_none());
        assert!(preview(1).is_some());
        assert!(attachments.error.is_none());
        assert_eq!(draft.next.files, [file(4, "same.png")]);
    })
    .await
}

#[tokio::test]
async fn opening_gallery_rejects_reused_files_in_another_message_or_session() -> anyhow::Result<()>
{
    pending(|attachments, draft, connection| {
        let opening = Opening::capture(attachments, draft, connection, TEXT.into()).unwrap();
        let item = Item::new(1, &draft.files[1]);
        let preview = |draft: &ActiveDraft, attachments: &Attachments, connection, text| {
            opening.gallery(attachments, draft, connection, text, &item)
        };
        let other = Client::new("https://example.invalid", None).unwrap();
        let here = Some(connection);
        assert!(preview(draft, attachments, here, TEXT).is_some());
        assert!(preview(draft, &Attachments::default(), here, TEXT).is_none());
        assert!(preview(draft, attachments, Some(other.connection_id()), TEXT).is_none());
        assert!(preview(draft, attachments, None, TEXT).is_none());
        assert!(preview(draft, attachments, here, "Edited").is_none());
        draft.machine = "elsewhere".into();
        assert!(preview(draft, attachments, here, TEXT).is_none());
        draft.machine = "host".into();
        let original = draft.identity.clone();
        draft.identity.adopt("other-session");
        draft.save(TEXT);
        let session = Opening::capture(attachments, draft, connection, TEXT.into()).unwrap();
        assert_ne!(opening.chip_id(&item), session.chip_id(&item));
        assert!(preview(draft, attachments, here, TEXT).is_none());
        draft.identity = Default::default();
        draft.identity.adopt(original.pending_session().unwrap());
        draft.save(TEXT);
        let message = Opening::capture(attachments, draft, connection, TEXT.into()).unwrap();
        assert_ne!(opening.chip_id(&item), message.chip_id(&item));
        assert!(preview(draft, attachments, here, TEXT).is_none());
        draft.identity = original;
        draft.save(TEXT);
        assert!(preview(draft, attachments, here, TEXT).is_some());
        draft.finish();
        assert!(preview(draft, attachments, here, TEXT).is_none());
    })
    .await
}

#[tokio::test]
async fn opening_preview_belongs_to_one_saved_submission() -> anyhow::Result<()> {
    pending(|attachments, draft, connection| {
        let opening = Opening::capture(attachments, draft, connection, TEXT.into()).unwrap();
        let current =
            |draft: &ActiveDraft| opening.current(attachments, draft, Some(connection), TEXT);
        let original = draft.slot.clone().unwrap();
        let saved = draft.saved().unwrap();
        draft
            .store
            .save_launcher(&draft.storage, None, Some(saved.clone()));
        let other = Uuid::from_u128(77);
        assert!(
            draft
                .store
                .begin_pending(&draft.storage, &original.scope, other, &saved)
        );
        draft.slot.as_mut().unwrap().id = other;
        assert!(draft.owns_attachments());
        let moved = Opening::capture(attachments, draft, connection, TEXT.into()).unwrap();
        let item = Item::new(0, &draft.files[0]);
        assert_ne!(opening.chip_id(&item), moved.chip_id(&item));
        assert!(!current(draft));
        draft.slot = Some(original.clone());
        assert!(current(draft));

        let mut changed = saved.clone();
        changed.text = "Updated elsewhere".into();
        assert!(draft.store.save_pending(
            &draft.storage,
            &original.scope,
            original.id,
            Some(changed)
        ));
        assert!(draft.owns_attachments());
        assert!(!current(draft));
        assert!(Opening::capture(attachments, draft, connection, TEXT.into()).is_none());
        let mut changed = saved;
        changed.files.swap(1, 2);
        assert!(draft.store.save_pending(
            &draft.storage,
            &original.scope,
            original.id,
            Some(changed)
        ));
        assert!(!current(draft));
        assert!(Opening::capture(attachments, draft, connection, TEXT.into()).is_none());
    })
    .await
}

#[tokio::test]
async fn a_late_click_cannot_delay_a_released_or_cancelled_copy_wait() -> anyhow::Result<()> {
    pending(|attachments, draft, connection| {
        draft.expected_files = Some(draft.files.len() + 1);
        draft.save(TEXT);
        attachments.staging = Some(Copying {
            field: Field::Opening,
            ticket: Ticket::new(&Source::File("next.pdf".into())),
            _task: Task::ready(()),
        });
        let (id, mut ready) = attachments.wait_for_opening().unwrap();
        let opening = Opening::capture(attachments, draft, connection, TEXT.into()).unwrap();
        let item = Item::new(0, &draft.files[0]);
        let preview = |attachments: &Attachments| {
            opening.gallery(attachments, draft, Some(connection), TEXT, &item)
        };
        assert!(preview(attachments).is_some());
        attachments.staging = None;
        attachments.resume_chat();
        assert_eq!(ready.try_recv(), Ok(()));
        assert!(preview(attachments).is_none());
        assert!(Opening::capture(attachments, draft, connection, TEXT.into()).is_none());
        assert!(attachments.cancel_opening(id));
        assert!(preview(attachments).is_none());
    })
    .await
}

#[tokio::test]
async fn opening_preview_cannot_interrupt_a_follow_up_picker_or_handoff() -> anyhow::Result<()> {
    pending(|attachments, draft, connection| {
        let opening = Opening::capture(attachments, draft, connection, TEXT.into()).unwrap();
        let available =
            |attachments: &Attachments| opening.current(attachments, draft, Some(connection), TEXT);
        attachments.picking = true;
        assert!(!available(attachments));
        attachments.picking = false;
        attachments.staging = Some(Copying {
            field: Field::FollowUp,
            ticket: Ticket::new(&Source::File("another.pdf".into())),
            _task: Task::ready(()),
        });
        assert!(available(attachments));
        let mut ready = attachments.ready_for_chat().unwrap();
        assert!(!available(attachments));
        attachments.staging = None;
        attachments.resume_chat();
        assert_eq!(ready.try_recv(), Ok(()));
        assert_eq!(draft.next.files, [file(4, "same.png")]);
    })
    .await
}
