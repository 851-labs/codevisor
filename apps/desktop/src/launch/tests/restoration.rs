use super::*;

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
async fn deleted_project_preferences_do_not_block_fresh_chats_or_retarget_edits()
-> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let (mut home, _) = restore(&store, "build", None);
    let project = selection("repo", true);
    let original = home.directory_target(project.clone(), Some(folder(true)), false);
    assert_eq!(original.location(), Some(&project));
    assert!(matches!(
        home.directory_target(project.clone(), None, false),
        Target::Scratch
    ));
    assert!(home.directory_target(project.clone(), None, true).pending());
    home.save("");
    assert!(
        home.directory_target(project.clone(), None, false)
            .pending()
    );
    let (blank, _) = restore(&store, "build", None);
    assert!(matches!(
        blank.directory_target(project.clone(), None, false),
        Target::Scratch
    ));
    drop(blank);
    home.save("unfinished");
    assert!(
        home.directory_target(project.clone(), None, false)
            .pending()
    );
    let (reopened, text) = restore(&store, "build", None);
    assert_eq!(text, "unfinished");
    assert!(reopened.directory_target(project, None, false).pending());
    drop((home, reopened, store));
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn a_missing_default_never_discards_a_staged_file_or_reserved_session() -> anyhow::Result<()>
{
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let project = selection("repo", true);
    let (mut home, _) = restore(&store, "build", None);
    let source = temp.path().join("keep.md");
    fs::write(&source, "keep").await?;
    home.files = files::stage(store.attachments.clone(), vec![source]).await?;
    home.save("");
    let (with_file, _) = restore(&store, "build", None);
    assert_eq!(with_file.files.len(), 1);
    assert!(
        with_file
            .directory_target(project.clone(), None, false)
            .pending()
    );
    home.files.clear();
    home.identity.reserve();
    home.save("");
    let (reserved, _) = restore(&store, "build", None);
    assert!(reserved.directory_target(project, None, false).pending());
    drop((home, with_file, reserved, store));
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn removing_the_checkout_keeps_the_draft_blocked_until_a_destination_is_chosen()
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
    assert!(unassigned.target.pending());
    assert_eq!(
        unassigned.target.selection(),
        Some(&selection("repo", true))
    );
    drop((unassigned, restored, home, store));
    writer.await?;
    Ok(())
}

#[test]
fn follow_up_owned_by_the_pending_launch_survives_a_restart() {
    let next = serde_json::json!({
        "text": "Continue here",
        "queued": [{
            "id": "35ef44e7-84db-41c8-9d44-9922f63a6d21",
            "action": "02039140-f741-454f-b727-782a295c9d68",
            "text": "One more thing"
        }]
    });
    let draft: super::LaunchDraft =
        serde_json::from_value(serde_json::json!({"next": next})).unwrap();
    assert!(draft.has_content());
    assert_eq!(serde_json::to_value(&draft).unwrap()["next"], next);
    let recovered = serde_json::to_value(draft.follow_up("side")).unwrap();
    assert_eq!(recovered["prompt"], "One more thing\n\nContinue here");
}

#[test]
fn side_chat_recovery_includes_queued_and_unsubmitted_files_in_order() {
    let file = |i, name| json!({"id":uuid::Uuid::from_u128(i),"name":name});
    let mut original = json!({
        "text":"opening", "files":[file(1,"first.txt")],
        "next":{"text":"note","files":[file(3,"last.txt")],"queued":[{
            "id":uuid::Uuid::from_u128(4),"action":uuid::Uuid::from_u128(5),
            "text":"second","files":[file(2,"second.txt")]
        }]}
    });
    let draft: LaunchDraft = serde_json::from_value(original.take()).unwrap();
    let recovered = draft.follow_up("scope");
    assert_eq!(
        recovered
            .staged_files()
            .map(|f| f.name.as_str())
            .collect::<Vec<_>>(),
        ["first.txt", "second.txt", "last.txt"]
    );
    assert_eq!(
        serde_json::to_value(recovered).unwrap()["prompt"],
        "opening\n\nsecond\n\nnote"
    );
}

#[tokio::test]
async fn heading_project_default_survives_reopening_without_saving_the_drafts_worktree_override()
-> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let mut prefs = preferences();
    let project = selection("another", true);
    let draft = Target::resolved(selection("another", false), Some(folder(true)));
    let active = draft.activated(project.clone(), None);
    assert!(!active.selection().unwrap().new_worktree);
    prefs.remember_project("build", project.clone());
    let prefs: ProjectPreferences = serde_json::from_slice(&serde_json::to_vec(&prefs)?)?;
    let (home, _) = ActiveDraft::restore(
        "build".into(),
        "build".into(),
        store.clone(),
        &ServerState::default(),
        None,
        Some(&prefs),
    );
    assert_eq!(home.target.selection(), Some(&project));
    assert_eq!(
        prefs.last_selection("local"),
        preferences().last_selection("local")
    );
    drop((home, store));
    writer.await?;
    Ok(())
}
