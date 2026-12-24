use super::*;
use crate::{
    drafts::Drafts,
    launch::{Existing, draft::ActiveDraft},
    profile::ServerState,
};
use serde_json::json;

fn remembered() -> RememberedDestination {
    RememberedDestination {
        account: "current".into(),
        composer: Destination {
            server: "host".into(),
            instance: "instance-1".into(),
            scope: Some("verified-route".into()),
            runner: false,
            name: "Host".into(),
        },
        sandbox: Some(
            serde_json::from_value(json!({
                "profile":"profile-id","account":"account-id","host":"host","provider":"tart"
            }))
            .unwrap(),
        ),
    }
}

#[test]
fn the_same_profile_identifier_does_not_transfer_between_cloud_accounts_or_server_instances() {
    let saved = remembered();
    let mut candidate = saved.composer.clone();
    candidate.name = "Renamed".into();
    assert!(saved.matches("current", &candidate));
    assert!(!saved.matches("replacement", &candidate));
    candidate.instance = "replacement".into();
    assert!(!saved.matches("current", &candidate));
    candidate = saved.composer.clone();
    candidate.scope = None;
    assert!(!saved.matches("current", &candidate));
    candidate = saved.composer.clone();
    candidate.server = "other".into();
    assert!(!saved.matches("current", &candidate));
    candidate = saved.composer.clone();
    candidate.runner = true;
    assert!(!saved.matches("current", &candidate));
}

#[test]
fn preferences_cannot_replay_an_existing_reservation_or_previous_release_channel() {
    let current = remembered();
    let mut encoded = serde_json::to_value(&current).unwrap();
    encoded["sandbox"]["reservation"] =
        json!({"id":"old","project":"another-project","harness":"old-agent"});
    encoded["sandbox"]["channel"] = json!("alpha");
    let restored: RememberedDestination = serde_json::from_value(encoded).unwrap();
    let plan = restored
        .sandbox
        .unwrap()
        .plan("stable", Some(restored.account));
    let encoded = serde_json::to_value(plan).unwrap();
    assert!(encoded["reservation"].is_null());
    assert_eq!(encoded["channel"], "stable");
    assert_eq!(encoded["profile"], "profile-id");
}

#[tokio::test]
async fn selection_is_only_considered_for_an_untouched_new_home() -> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let (store, writer) = Drafts::load(temp.path())?;
    let state = ServerState {
        new_chat_destination: Some(remembered()),
        ..Default::default()
    };
    let restore = |pane: Option<Existing>| {
        ActiveDraft::restore(
            "host".into(),
            "host".into(),
            store.clone(),
            &state,
            pane,
            None,
        )
    };
    let (mut fresh, _) = restore(None);
    assert_eq!(fresh.initial.as_ref(), state.new_chat_destination.as_ref());
    assert!(fresh.sandbox.is_none());
    fresh.save("unsent");
    assert!(fresh.initial.is_none());
    let (saved, text) = restore(None);
    assert_eq!(text, "unsent");
    assert!(saved.initial.is_none());
    assert!(saved.sandbox.is_none());
    let (side, _) = restore(Some(Existing {
        workspace: "work".into(),
        project: "project".into(),
        pane: "pane".into(),
        worktree: None,
    }));
    assert!(side.initial.is_none());
    drop((fresh, saved, side, store));
    writer.await?;
    Ok(())
}
