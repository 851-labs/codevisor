use super::*;
use crate::{
    drafts::Drafts,
    launch::{Origin, files::StagedFile},
    profile::ServerState,
};
use desktop_core::Client;
use uuid::Uuid;

fn missing() -> Target {
    Target::Missing(MissingCheckout {
        machine_id: "host".into(),
        repo_key: "git.example/team/app".into(),
        name: "Source".into(),
        source: None,
        new_worktree: true,
    })
}

fn project() -> Selection {
    Selection {
        id: "new-id".into(),
        name: "Cloned".into(),
        new_worktree: true,
    }
}

fn directory() -> ProjectDirectory {
    ProjectDirectory {
        path: "/workspace/app".into(),
        is_git: true,
    }
}

fn begin(store: Drafts) -> ActiveDraft {
    let (mut draft, _) = ActiveDraft::restore(
        "host".into(),
        "host".into(),
        store,
        &ServerState::default(),
        None,
        None,
    );
    draft.target = missing();
    draft.identity.begin();
    draft.save("Opening message");
    draft.detach("owner").unwrap();
    draft
}

#[tokio::test]
async fn only_an_untouched_composer_inherits_a_checkout_that_finished_late() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(dir.path())?;
    let (mut home, _) = ActiveDraft::restore(
        "host".into(),
        "host".into(),
        store,
        &ServerState::default(),
        None,
        None,
    );
    assert!(home.follows_project(None, ""));
    home.parameters.insert("effort".into(), "high".into());
    home.save("");
    assert!(home.follows_project(None, ""));
    assert!(!home.follows_project(None, " "));
    home.target = missing();
    assert!(!home.follows_project(None, ""));
    home.target = Target::Project(project(), directory());
    assert!(!home.follows_project(None, ""));
    assert!(home.follows_project(Some(&project()), ""));
    home.save("Changed");
    assert!(!home.follows_project(Some(&project()), ""));
    home.save("");
    home.identity.begin();
    assert!(!home.follows_project(Some(&project()), ""));
    drop(home);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn checkout_keeps_the_original_send_and_independent_follow_up_on_restart()
-> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(dir.path())?;
    let connection = Client::new("https://host.invalid", None)?.connection_id();
    let mut draft = begin(store);
    let id = draft.slot.as_ref().unwrap().id;
    let identity = draft.identity.clone();
    let opening = Opening::capture(&draft, connection).unwrap();
    draft.next.files.push(StagedFile {
        id: Uuid::from_u128(1),
        name: "next.txt".into(),
    });
    draft.save("Opening message");
    let next = draft.next.clone();
    draft.target = opening
        .checkout_target(&draft, connection, &project(), directory())
        .unwrap();
    draft.save("Opening message");
    assert!(!opening.matches(&draft, connection));
    draft.store.checkpoint().await?;
    drop(draft);
    writer.await?;

    let (store, writer) = Drafts::load(dir.path())?;
    let saved = store.pending_launch("host", "owner", id).unwrap();
    assert!(saved.missing.is_none());
    assert_eq!(saved.project.as_ref(), Some(&project()));
    let (restored, text) = ActiveDraft::restore(
        "host".into(),
        "host".into(),
        store,
        &ServerState::default(),
        Origin::resume("owner".into(), id, saved),
        None,
    );
    assert_eq!(text, "Opening message");
    assert!(restored.identity == identity);
    assert!(restored.next == next);
    assert!(restored.files.is_empty());
    drop(restored);
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn checkout_cannot_resume_a_different_draft_connection_or_run_location() -> anyhow::Result<()>
{
    let dir = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(dir.path())?;
    let mut draft = begin(store);
    let connect = || {
        Client::new("https://host.invalid", None)
            .unwrap()
            .connection_id()
    };
    let connection = connect();
    let opening = Opening::capture(&draft, connection).unwrap();
    let resolve =
        |draft: &ActiveDraft| opening.checkout_target(draft, connection, &project(), directory());
    assert!(resolve(&draft).is_some());
    assert!(
        opening
            .checkout_target(&draft, connect(), &project(), directory())
            .is_none()
    );
    let changed = Selection {
        new_worktree: false,
        ..project()
    };
    assert!(
        opening
            .checkout_target(&draft, connection, &changed, directory())
            .is_none()
    );
    let folder = ProjectDirectory {
        is_git: false,
        ..directory()
    };
    assert!(
        opening
            .checkout_target(&draft, connection, &project(), folder)
            .is_none()
    );
    draft.save("Other prompt");
    assert!(resolve(&draft).is_none());
    draft.save("Opening message");
    assert!(resolve(&draft).is_some());
    draft.target = Target::Scratch;
    assert!(resolve(&draft).is_none());
    draft.target = missing();
    draft.finish();
    assert!(resolve(&draft).is_none());
    drop(draft);
    writer.await?;
    Ok(())
}
