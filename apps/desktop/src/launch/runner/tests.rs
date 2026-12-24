use super::*;
use crate::{drafts::Drafts, launch::files::StagedFile, profile::ServerState};
use desktop_projects::Selection;
use serde_json::json;

fn fixture() -> Project {
    serde_json::from_value(
        json!({"id":"5c053556-33c3-4dbc-b7e0-501ae31048e4","name":"Checkout",
        "locations":[{"serverId":"runner","folderPath":"/home/user/app","isGitRepository":true}]}),
    )
    .unwrap()
}

#[test]
fn a_git_backed_runner_always_uses_its_single_project_directory() {
    let projects = [fixture()];
    let target = project(&projects, "runner").unwrap();
    assert!(target.location().is_none());
    assert_eq!(target.cwd(), Some("/home/user/app"));
    assert!(!target.selection().unwrap().new_worktree);
    assert!(accepts(&Target::Scratch, &target));
    let mut same = target.selection().unwrap().clone();
    same.id.make_ascii_uppercase();
    assert!(accepts(&Target::Pending(same), &target));
    let other = Selection {
        id: "other".into(),
        name: "Checkout".into(),
        new_worktree: false,
    };
    assert!(!accepts(&Target::Pending(other), &target));
}

#[test]
fn missing_foreign_and_ambiguous_checkouts_never_resolve_to_scratch() {
    let mut one = fixture();
    assert!(project(&[], "runner").is_err());
    assert!(project(&[one.clone(), one.clone()], "runner").is_err());
    assert!(project(std::slice::from_ref(&one), "new-device").is_err());
    one.is_bot = true;
    assert!(project(std::slice::from_ref(&one), "runner").is_err());
    one.is_bot = false;
    one.locations.push(one.locations[0].clone());
    assert!(project(std::slice::from_ref(&one), "runner").is_err());
    one.locations.pop();
    one.locations[0].folder_path = "relative".into();
    assert!(project(std::slice::from_ref(&one), "runner").is_err());
    one.locations.clear();
    assert!(project(&[one], "runner").is_err());
}

#[test]
fn unsupported_drafts_require_an_explicit_change() {
    assert!(blocked(false, false, false, None).is_none());
    assert!(blocked(false, false, false, Some("codex")).is_none());
    assert!(
        blocked(false, false, false, Some("other"))
            .unwrap()
            .contains("Codex")
    );
    for (files, goal, mode) in [
        (true, false, false),
        (false, true, false),
        (false, false, true),
        (true, true, true),
    ] {
        assert!(blocked(files, goal, mode, Some("codex")).is_some());
    }
}

#[tokio::test]
async fn a_profile_needs_a_matching_runner_until_the_guest_attempt_is_saved() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let restore = |store: &Drafts| {
        ActiveDraft::restore(
            "source".into(),
            "source".into(),
            store.clone(),
            &ServerState::default(),
            None,
            None,
        )
    };
    let (mut draft, _) = restore(&store);
    let mut plan = json!({"profile":"cloud-profile", "provider":"daytona", "channel":"alpha"});
    draft.sandbox = Some(serde_json::from_value(plan.clone())?);
    assert!(!draft.targets_runner(|_| true));
    plan["reservation"] = json!({"id":"reserved", "project":"source-project", "harness":"codex"});
    draft.sandbox = Some(serde_json::from_value(plan)?);
    draft.identity.begin();
    assert!(!draft.targets_runner(|id| id == "other"));
    assert!(draft.targets_runner(|id| id == "reserved"));
    assert!(draft.runner_blocker(Some("other")).is_some());

    let mut identity = serde_json::to_value(&draft.identity)?;
    identity["progress"] = json!({"Runner":{
        "device":"guest", "project":"managed", "folder":"/app", "title":"First message",
        "settings":{"model":"chosen","effort":"low"}, "sandbox":"reserved",
        "workspace":draft.identity.workspace(), "opened":false
    }});
    draft.identity = serde_json::from_value(identity)?;
    draft.files.push(StagedFile {
        id: uuid::Uuid::nil(),
        name: "notes.txt".into(),
    });
    draft.mode = Some("plan".into());
    draft.goal = true;
    draft.save("First message");
    drop(draft);
    let (mut retry, text) = restore(&store);
    assert_eq!(text, "First message");
    assert!(retry.targets_runner(|_| false));
    assert!(retry.runner_blocker(None).unwrap().contains("attachments"));
    assert_eq!(retry.files.remove(0).name, "notes.txt");
    assert!(retry.runner_blocker(None).unwrap().contains("Goal"));
    retry.goal = false;
    assert!(retry.runner_blocker(None).unwrap().contains("mode"));
    retry.mode = None;
    assert!(retry.runner_blocker(Some("other")).is_none());
    assert_eq!(retry.identity.runner_config().unwrap()["model"], "chosen");
    assert_eq!(retry.identity.runner_config().unwrap()["effort"], "low");
    drop((store, retry));
    writer.await?;
    Ok(())
}
