use super::*;
use desktop_projects::{PickerTarget, ProjectDirectory, ProjectEvent, Selection};
use serde_json::json;
use tokio::fs;

fn selection(id: &str, new_worktree: bool) -> Selection {
    Selection {
        id: id.into(),
        name: "App".into(),
        new_worktree,
    }
}

fn folder(is_git: bool) -> ProjectDirectory {
    ProjectDirectory {
        path: r"D:\Source\App".into(),
        is_git,
    }
}

fn preferences() -> ProjectPreferences {
    serde_json::from_value(json!({
        "last": {
            "build": {"id": "repo", "name": "App", "new_worktree": true},
            "local": {"id": "notes", "name": "Notes", "new_worktree": false}
        }
    }))
    .unwrap()
}

fn restore(store: &Drafts, machine: &str, pane: Option<Existing>) -> (ActiveDraft, String) {
    ActiveDraft::restore(
        machine.into(),
        store.clone(),
        &ServerState::default(),
        pane,
        Some(&preferences()),
    )
}

#[test]
fn project_and_run_location_open_separate_menus_with_the_current_choice() {
    let project = selection("repo", true);
    let selected = ProjectEvent::Selected(Some(project.clone()));
    let update = Target::Scratch.picker_update(&selected, |_| None);
    assert!(update.dismiss);
    let pending = update.target.unwrap();
    assert_eq!(pending.selection(), Some(&project));
    assert_eq!(pending.picker(Control::Location), None);
    let update = Target::Scratch.picker_update(&selected, |_| Some(folder(true)));
    let git = update.target.unwrap();
    assert_eq!(
        git.picker(Control::Project),
        Some(PickerTarget::Projects(Some(project.clone())))
    );
    assert_eq!(
        git.picker(Control::Location),
        Some(PickerTarget::RunLocation(project.clone()))
    );
    assert_eq!(git.cwd(), Some(r"D:\Source\App"));

    let plain = Target::resolved(project.clone(), Some(folder(false)));
    assert_eq!(plain.picker(Control::Location), None);
    assert_eq!(plain.selection(), Some(&selection("repo", false)));
    assert_eq!(plain.cwd(), Some(r"D:\Source\App"));

    let deleted = Target::resolved(project, None);
    assert_eq!(
        deleted.picker(Control::Project),
        Some(PickerTarget::Projects(None))
    );
    assert_eq!(deleted.picker(Control::Location), None);
    assert_eq!(deleted.cwd(), None);
}

#[test]
fn activating_the_current_project_preserves_its_run_location() {
    let saved = selection("repo", true);
    let pending = Target::selected(Some(saved.clone()));
    let resumed = pending.activated(Some(selection("REPO", false)));
    assert!(resumed.selection().unwrap().new_worktree);

    let current = Target::resolved(saved.clone(), Some(folder(true)));
    let resumed = current.activated(Some(selection("repo", false)));
    assert_eq!(
        resumed.picker(Control::Location),
        Some(PickerTarget::RunLocation(saved))
    );
    let choose_directory = ProjectEvent::Selected(Some(selection("repo", false)));
    let picked = resumed.picker_update(&choose_directory, |_| Some(folder(true)));
    assert_eq!(
        picked.target.unwrap().selection(),
        Some(&selection("repo", false))
    );

    let other = current.activated(Some(selection("other", false)));
    assert_eq!(other.selection(), Some(&selection("other", false)));
    assert_eq!(other.cwd(), None);
}

#[test]
fn favoriting_keeps_the_picker_open_and_only_selecting_no_project_clears_the_choice() {
    let project = selection("repo", true);
    let git = Target::resolved(project.clone(), Some(folder(true)));
    let update = git.picker_update(&ProjectEvent::Changed, |_| {
        Some(ProjectDirectory {
            path: "/moved/app".into(),
            is_git: true,
        })
    });
    assert!(!update.dismiss);
    let refreshed = update.target.unwrap();
    assert_eq!(refreshed.selection(), Some(&project));
    assert_eq!(refreshed.cwd(), Some("/moved/app"));
    let cancel = git.picker_update(&ProjectEvent::Close, |_| None);
    assert!(cancel.dismiss);
    assert!(cancel.target.is_none());
    let clear = git.picker_update(&ProjectEvent::Selected(None), |_| None);
    assert!(clear.dismiss);
    assert!(matches!(clear.target, Some(Target::Scratch)));
}

#[tokio::test]
async fn only_a_fresh_home_draft_uses_the_machines_remembered_choice() -> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let (mut home, _) = restore(&store, "build", None);
    assert_eq!(home.target.selection(), Some(&selection("repo", true)));
    assert_eq!(home.target.cwd(), None);
    assert!(
        restore(&store, "other", None)
            .0
            .target
            .selection()
            .is_none()
    );

    home.retarget(Target::Scratch, "keep this unassigned");
    let (restored, text) = restore(&store, "build", None);
    assert_eq!(text, "keep this unassigned");
    assert_eq!(
        restored.target.picker(Control::Project),
        Some(PickerTarget::Projects(None))
    );

    let tab = Existing {
        workspace: "work".into(),
        project: "host".into(),
        pane: "side".into(),
        worktree: Some("host-tree".into()),
    };
    let (pane, text) = restore(&store, "build", Some(tab));
    assert!(text.is_empty());
    assert_eq!(pane.target.pane(), Some("side"));
    assert_eq!(pane.target.picker(Control::Project), None);
    assert_eq!(pane.target.picker(Control::Location), None);
    drop((pane, restored, home, store));
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn removing_git_then_the_project_keeps_the_prompt_and_updates_the_saved_location()
-> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let (mut home, _) = restore(&store, "build", None);
    let project = selection("repo", true);
    home.retarget(
        Target::resolved(project.clone(), Some(folder(true))),
        "in progress",
    );
    home.retarget(
        Target::resolved(project.clone(), Some(folder(false))),
        "in progress",
    );
    let (restored, text) = restore(&store, "build", None);
    assert_eq!(text, "in progress");
    assert_eq!(restored.target.selection(), Some(&selection("repo", false)));
    home.retarget(Target::resolved(project, None), &text);
    let (unassigned, text) = restore(&store, "build", None);
    assert_eq!(text, "in progress");
    assert_eq!(unassigned.target.selection(), None);
    drop((unassigned, restored, home, store));
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn retargeting_preserves_the_machine_draft_and_staged_files_across_restarts()
-> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let source = temp.path().join("notes.md");
    fs::write(&source, "original bytes").await?;
    let (mut draft, _) = restore(&store, "build", None);
    draft.files = files::stage(store.attachments.clone(), vec![source.clone()]).await?;
    fs::remove_file(source).await?;
    draft.preferred = Some(("agent".into(), "model".into()));
    draft.parameters.insert("effort".into(), "high".into());
    draft.save("prompt");
    let first = draft.identity.clone();

    draft.retarget(
        Target::resolved(selection("repo", true), Some(folder(true))),
        "prompt",
    );
    assert!(draft.identity == first);
    draft.retarget(
        Target::resolved(selection("repo", false), Some(folder(true))),
        "prompt",
    );
    assert!(draft.identity != first);
    let second = draft.identity.clone();
    draft.retarget(
        Target::selected(Some(selection("another", false))),
        "prompt",
    );
    assert!(draft.identity != second);
    let retry = draft.identity.clone();
    restore(&store, "local", None).0.save("local prompt");
    drop((draft, store));
    writer.await?;

    let (store, writer) = Drafts::load(temp.path())?;
    let (draft, text) = restore(&store, "build", None);
    assert_eq!(text, "prompt");
    assert_eq!(draft.target.selection(), Some(&selection("another", false)));
    assert_eq!(draft.preferred, Some(("agent".into(), "model".into())));
    assert_eq!(draft.parameters["effort"], "high");
    assert!(draft.identity == retry);
    assert_eq!(draft.files.len(), 1);
    let file = draft.files[0].path(&store.attachments).await?;
    assert_eq!(fs::read_to_string(file).await?, "original bytes");
    let (local, text) = restore(&store, "local", None);
    assert_eq!(text, "local prompt");
    assert_eq!(local.target.selection().unwrap().id, "notes");
    assert!(local.files.is_empty());
    drop((local, draft, store));
    writer.await?;
    Ok(())
}
