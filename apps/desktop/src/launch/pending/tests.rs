use super::*;
use crate::{
    drafts::Drafts,
    launch::{Target, files::StagedFile},
    profile::ServerState,
};

fn restore(store: &Drafts, source: Origin) -> (ActiveDraft, String) {
    ActiveDraft::restore(
        "host".into(),
        "host".into(),
        store.clone(),
        &ServerState::default(),
        source,
        None,
    )
}

#[tokio::test]
async fn new_chat_keeps_two_attempts_and_home_independent_across_quit_and_retry()
-> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let scope = "local-owner";
    let (mut first, _) = restore(&store, Origin::Normal(None));
    first.identity.begin();
    first.save("First");
    let a = first.detach(scope).unwrap();
    let (mut second, text) = restore(&store, Origin::Normal(None));
    assert!(text.is_empty());
    second.identity.begin();
    second.save("Second");
    let b = second.detach(scope).unwrap();
    assert!(second.detach(scope).is_none());
    assert_ne!(a, b);
    let saved_id = first.identity.clone();
    let (mut home, _) = restore(&store, Origin::Normal(None));
    home.save("Unsent");
    first.save("Edited first");
    assert_eq!(store.pending_ids("host", scope), vec![b, a]);
    drop((first, second, home, store));
    writer.await?;

    let (store, writer) = Drafts::load(temp.path())?;
    let saved = store.pending_launch("host", scope, a).unwrap();
    assert_eq!(saved.pending_snapshot().title, "Edited first");
    let (mut retry, text) = restore(&store, Origin::resume(scope.into(), a, saved));
    assert_eq!(text, "Edited first");
    retry.identity.begin();
    assert!(retry.identity == saved_id);
    retry.finish();
    retry.save("late callback");
    assert_eq!(store.pending_ids("host", scope), vec![b]);
    assert_eq!(
        store.pending_launch("host", scope, b).unwrap().text,
        "Second"
    );
    assert_eq!(restore(&store, Origin::Normal(None)).1, "Unsent");
    drop((retry, store));
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn prewarming_and_side_chats_never_move_the_home_draft_into_a_pending_slot()
-> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let (mut home, _) = restore(&store, Origin::Normal(None));
    home.save("Still typing");
    assert!(home.detach("owner").is_none());
    let (mut side, _) = restore(
        &store,
        Origin::Normal(Some(Existing {
            pane: "pane".into(),
            project: "p".into(),
            workspace: "w".into(),
            worktree: None,
        })),
    );
    side.identity.begin();
    side.save("Side chat");
    assert!(side.detach("owner").is_none());
    assert_eq!(store.launcher("host", None).unwrap().text, "Still typing");
    assert_eq!(
        store.launcher("host", Some("pane")).unwrap().text,
        "Side chat"
    );
    assert!(store.pending_ids("host", "owner").is_empty());
    assert!(matches!(side.target, Target::Pane(_)));
    drop((home, side, store));
    writer.await?;
    Ok(())
}

#[test]
fn execution_is_pinned_to_the_original_checkout_and_owner() {
    let execution = |scope: &str, project: &str| Execution {
        scope: scope.to_owned(),
        project: Some(project.into()),
    };
    let mut draft = LaunchDraft::default();
    draft.identity.begin();
    assert_eq!(
        draft.identity.worktree_attempt(),
        desktop_projects::WorktreeAttempt::New
    );
    assert!(draft.identity.bind_execution(execution("guest", "repo")));
    let restored = serde_json::to_value(&draft).unwrap();
    let mut draft: LaunchDraft = serde_json::from_value(restored).unwrap();
    assert_eq!(
        draft.identity.worktree_attempt(),
        desktop_projects::WorktreeAttempt::Resume
    );
    assert!(!draft.identity.bind_execution(execution("guest", "other")));
    assert!(
        !draft
            .identity
            .bind_execution(execution("replacement", "repo"))
    );
    assert!(draft.identity.bind_execution(execution("guest", "repo")));
    let info = draft.pending_snapshot();
    assert_eq!(info.project.as_deref(), Some("repo"));
    assert_eq!(info.scope.as_deref(), Some("guest"));
    assert!(info.session.is_some());
    assert_eq!(info.status, "Resume draft");
    draft.project = Some(desktop_projects::Selection {
        id: "repo".into(),
        name: "Test project".into(),
        new_worktree: true,
    });
    assert_eq!(draft.pending_snapshot().status, "Resume setup");
    draft.project.as_mut().unwrap().new_worktree = false;
    assert_eq!(draft.pending_snapshot().status, "Resume draft");
}

#[test]
fn sidebar_title_reuses_first_message_title_and_falls_back_to_safe_attachment_labels() {
    let mut draft = LaunchDraft::default();
    draft.files.push(StagedFile {
        id: Uuid::nil(),
        name: "Only document.pdf".into(),
    });
    assert_eq!(draft.pending_snapshot().title, "Only document.pdf");
    draft.files[0].name = "../unexpected".into();
    assert_eq!(draft.pending_snapshot().title, "Unavailable attachment");
    draft.text = format!("  {}\nnot included", "👩‍🚀".repeat(49));
    assert_eq!(
        draft.pending_snapshot().title,
        format!("{}…", "👩‍🚀".repeat(48))
    );
}
