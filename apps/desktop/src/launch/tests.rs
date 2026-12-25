use super::*;
use desktop_projects::{PickerTarget, ProjectDirectory, ProjectEvent, Selection};
use serde_json::json;
use tokio::fs;

#[tokio::test]
async fn model_changes_keep_only_the_same_harness_mode_and_supported_target_parameters()
-> anyhow::Result<()> {
    use desktop_chat::model_picker::{Model, apply_selections, parameter_summary};
    use std::collections::BTreeMap;

    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let (mut draft, _) = restore(&store, "build", None);
    let model = |harness: &str, value: &str| Model {
        harness: harness.into(),
        field: Some("agent-model".into()),
        value: value.into(),
        name: format!("Model {value}"),
    };
    let original = model("studio", "a");
    draft.preferred = Some(original.key());
    draft.parameters = BTreeMap::from([
        ("effort".into(), "low".into()),
        ("speed".into(), "fast".into()),
        ("mode".into(), "plan".into()),
    ]);
    let catalog = serde_json::from_value(json!({"harnesses":[{
        "harness":{"id":"studio","enabled":true},
        "configOptions":[
            {"id":"agent-model","category":"model","name":"Model","currentValue":"a","options":[{"value":"a","name":"Model a"}]},
            {"id":"mode","name":"Mode","currentValue":"plan","options":[{"value":"plan","name":"Plan"}]}
        ]
    }]}))?;
    let selection = ModelSelection::Ready {
        model: original.clone(),
        config: desktop_chat::composer::ComposerConfig::resolve(
            &catalog,
            &original,
            &mut BTreeMap::new(),
        )
        .unwrap(),
        scoped: None,
    };
    let remembered = BTreeMap::from([
        ("effort".into(), "high".into()),
        ("length".into(), "long".into()),
    ]);
    let restored = selection.requested_settings(&draft, &original, remembered.clone());
    assert_eq!(restored["effort"], "low");
    assert_eq!(restored["speed"], "fast");
    let next = model("studio", "b");
    let mut requested = selection.requested_settings(&draft, &next, remembered.clone());
    let mut options: Vec<desktop_chat::Setting> = serde_json::from_value(json!([
        {"id":"effort","name":"Reasoning","category":"thought_level","currentValue":"low",
         "options":[{"value":"low","name":"Low"},{"value":"high","name":"High"}]},
        {"id":"mode","name":"Mode","currentValue":"build","options":[{"value":"plan","name":"Plan"}]},
        {"id":"length","name":"Length","currentValue":"short","options":[{"value":"short","name":"Short"}]}
    ]))?;
    apply_selections(&mut options, &mut requested);
    assert_eq!(parameter_summary(&options).as_deref(), Some("High · Short"));
    assert_eq!(
        next.selections(&requested),
        BTreeMap::from([
            ("agent-model".into(), "b".into()),
            ("effort".into(), "high".into()),
            ("mode".into(), "plan".into())
        ])
    );
    let other = model("different", "a");
    assert_eq!(
        selection.requested_settings(&draft, &other, remembered.clone()),
        remembered
    );
    let retry = ModelSelection::Retry {
        key: next.key(),
        parameters: requested.clone(),
    };
    assert!(retry.model().is_none());
    assert_eq!(retry.preferred(&draft), Some(&next.key()));
    assert_eq!(
        retry.requested_settings(&draft, &next, BTreeMap::new()),
        requested
    );
    assert_eq!(draft.preferred, Some(original.key()));
    drop((store, draft));
    writer.await?;
    Ok(())
}

#[test]
fn model_choice_preserves_harness_specific_keys_and_filters_disabled_harnesses() {
    let catalog: Catalog = serde_json::from_value(json!({"harnesses":[
        {"harness":{"id":"agent","name":"Work","enabled":true},"configOptions":[
            {"id":"provider-model","name":"Model","category":"model","currentValue":"ids/selected",
             "options":[{"group":"local","name":"Local","options":[
                {"value":"ids/selected","name":"Model Name"}]}]}]},
        {"harness":{"id":"disabled","name":"Unavailable","enabled":false}}
    ]}))
    .unwrap();
    assert!(catalog.find(&("disabled".into(), String::new())).is_none());
    assert!(catalog.find(&("agent".into(), "removed".into())).is_none());
    let key = ("agent".into(), "ids/selected".into());
    let model = catalog.find(&key).unwrap();
    assert_eq!(model.key(), key);
    assert_eq!(model.name, "Model Name");
    let parameters = std::collections::BTreeMap::from([("effort".into(), "high".into())]);
    let sent = model.selections(&parameters);
    assert_eq!(sent.len(), 2);
    assert_eq!(sent["effort"], "high");
    assert_eq!(sent["provider-model"], "ids/selected");
}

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

    let deleted = Target::resolved(project.clone(), None);
    assert!(deleted.pending());
    assert_eq!(
        deleted.picker(Control::Project),
        Some(PickerTarget::Projects(Some(project)))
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
    let file = draft.files[0].device(&store.attachments).unwrap();
    assert_eq!(file.bytes(64).await?, b"original bytes");
    let (local, text) = restore(&store, "local", None);
    assert_eq!(text, "local prompt");
    assert_eq!(local.target.selection().unwrap().id, "notes");
    assert!(local.files.is_empty());
    drop((local, draft, store));
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn side_chat_reservation_and_armed_goal_restore_independently_of_home() -> anyhow::Result<()>
{
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let existing = Existing {
        workspace: "workspace".into(),
        project: "project".into(),
        pane: "side".into(),
        worktree: None,
    };
    let (mut draft, _) = restore(&store, "build", Some(existing.clone()));
    draft.identity.adopt("side-session");
    draft.goal = true;
    draft.mode = Some("build".into());
    draft.preferred = Some(("studio".into(), "small".into()));
    draft.remember_effort("high");
    draft.preferred = Some(("studio".into(), "large".into()));
    assert_eq!(draft.previous_effort(), None);
    draft.remember_effort("low");
    draft.preferred = Some(("studio".into(), "small".into()));
    draft.save("finish\nthis change");
    assert_eq!(
        store
            .launcher("build", Some("side"))
            .unwrap()
            .pending_session(),
        Some("side-session")
    );
    assert!(store.launcher("build", None).is_none());
    drop((draft, store));
    writer.await?;

    let (store, writer) = Drafts::load(temp.path())?;
    let (draft, text) = restore(&store, "build", Some(existing));
    assert!(draft.goal);
    assert_eq!(draft.mode.as_deref(), Some("build"));
    assert_eq!(draft.previous_effort(), Some("high"));
    assert_eq!(text, "finish\nthis change");
    assert_eq!(draft.identity.pending_session(), Some("side-session"));
    drop((draft, store));
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn changing_the_run_machine_does_not_replace_its_existing_draft_even_after_restart()
-> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let (mut remote, _) = restore(&store, "other", None);
    remote.save("a separate draft");
    let (mut home, _) = restore(&store, "home", None);
    home.destination = Some(draft::Destination {
        server: "other".into(),
        instance: "key".into(),
        scope: None,
        runner: false,
        name: "Linux".into(),
    });
    home.machine = "other".into();
    let missing = desktop_projects::MissingCheckout {
        machine_id: "other".into(),
        source: None,
        repo_key: "org/repo".into(),
        name: "Repo".into(),
        new_worktree: true,
    };
    home.retarget(Target::Missing(missing.clone()), "clone me");
    drop((remote, home, store));
    writer.await?;
    let (store, writer) = Drafts::load(temp.path())?;
    let (home, text) = restore(&store, "home", None);
    assert_eq!(text, "clone me");
    assert_eq!(home.owner, "home");
    assert_eq!(home.machine, "other");
    assert_eq!(home.destination.as_ref().unwrap().instance, "key");
    assert_eq!(home.target.missing(), Some(&missing));
    let (other, text) = restore(&store, "other", None);
    assert_eq!(text, "a separate draft");
    assert!(other.destination.is_none());
    drop((home, other, store));
    writer.await?;
    Ok(())
}

#[tokio::test]
async fn retargeted_quotes_keep_their_original_ranges_in_a_follow_up_after_relaunch()
-> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let (mut home, _) = restore(&store, "host", None);
    let tag = r#"<codevisor-quote role="user" message="q">reply</codevisor-quote>"#;
    let prefix = format!("{tag} then 🐚 ");
    let prompt = format!("{prefix}{tag}");
    let links = json!([{"start": prefix.len(), "end": prompt.len()}]);
    home.quote_links = serde_json::from_value(links.clone())?;
    home.retarget(Target::selected(Some(selection("target", false))), &prompt);
    drop((home, store));
    writer.await?;

    let (store, writer) = Drafts::load(temp.path())?;
    let (home, text) = restore(&store, "host", None);
    let editor = home.quote_links.restore(text);
    assert_eq!(editor.tokens().len(), 1);
    assert!(editor.text().starts_with(prefix.as_str()));
    let follow = serde_json::to_value(home.saved().unwrap().follow_up("scope"))?;
    assert_eq!(follow["quoteLinks"], links);
    assert_eq!(follow["prompt"], prompt);
    drop((home, store));
    writer.await?;
    Ok(())
}
