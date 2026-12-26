use super::*;
use desktop_core::{
    Client,
    navigation::{Machine as Info, WorktreeBase},
};
use serde_json::json;

fn access() -> MachineAccess {
    MachineAccess {
        local_device_id: Some("home".into()),
        verified_keys: [("peer".into(), "fingerprint".into())].into(),
        ..Default::default()
    }
}

fn online(id: &str, access: &MachineAccess) -> (Scope, Endpoint) {
    let machine:Info=serde_json::from_value(json!({"id":id,"machineId":format!("{id}-instance"),"name":id,"version":"dev","platform":"linux"})).unwrap();
    let route = if id == "home" {
        Route::Development
    } else {
        Route::Relay {
            account: "account".into(),
            device: id.into(),
        }
    };
    let owner = Owner::new(&machine, route);
    (
        Scope::verified("account", &owner, id, access).unwrap(),
        (machine, Client::new("http://127.0.0.1:1234", None).unwrap()),
    )
}

fn project(server: &str) -> Checkout {
    Checkout::collect(server,&[serde_json::from_value(json!({
        "id":"app","createdAt":"2026-11-01","name":"Example","repoKey":"git.example/app",
        "locations":[{"serverId":server,"projectId":"app","id":"folder","folderPath":"/app","isGitRepository":true}],
        "defaultRunLocation":"projectDirectory"
    })).unwrap()]).pop().unwrap()
}

fn offline(access: &MachineAccess) -> (Registry, Fleet<'_>) {
    let mut fleet = Fleet {
        account: "account",
        access,
        online: vec![online("home", access), online("peer", access)],
    };
    let mut registry = Registry::default();
    for (scope, (_, client)) in &fleet.online {
        registry.observe(
            &fleet,
            client.connection_id(),
            vec![project(&scope.owner.server)],
        );
    }
    fleet.online.pop();
    (registry, fleet)
}

fn saved(fleet: &Fleet, changes: Vec<DefaultChange>) -> Edit {
    let project = project("home");
    Edit::Saved {
        changes,
        members: vec![Member {
            connection: fleet.online[0].1.1.connection_id(),
            project: project.id,
            folder: project.folder,
            path: project.path,
            repository: project.repository,
        }],
    }
}

fn base(branch: &str) -> DefaultChange {
    DefaultChange::WorktreeBase(Some(WorktreeBase {
        remote: "origin".into(),
        branch: branch.into(),
    }))
}

#[test]
fn a_saved_change_survives_restart_and_needs_both_current_routes() {
    let access = access();
    let (mut registry, mut fleet) = offline(&access);
    registry.edit(&fleet, saved(&fleet, vec![base("develop")]));
    let mut restored: Registry =
        serde_json::from_slice(&serde_json::to_vec(&registry).unwrap()).unwrap();
    assert!(restored == registry);
    assert_eq!(restored.jobs(&fleet).count(), 0);
    let home = online("home", &access);
    fleet.online = vec![online("peer", &access)];
    assert_eq!(restored.jobs(&fleet).count(), 0);
    let connection = home.1.1.connection_id();
    fleet.online.push(home);
    let job = restored.jobs(&fleet).next().unwrap();
    assert_eq!(connection, job.source.1.connection_id());
    assert_eq!(job.target.0.id, "peer");
    assert!(job.change == base("develop"));
    restored.complete(job.id, Decision::Done);
    assert!(restored.pending.is_empty());
}

#[test]
fn changes_supersede_only_the_same_field_and_stale_completions_or_cancels_are_harmless() {
    let access = access();
    let (mut registry, fleet) = offline(&access);
    registry.edit(
        &fleet,
        saved(
            &fleet,
            vec![
                base("first"),
                DefaultChange::DefaultRunLocation("newWorktree".into()),
            ],
        ),
    );
    assert_eq!(registry.pending.len(), 2);
    let old = registry.pending[0].id;
    registry.edit(&fleet, saved(&fleet, vec![base("second")]));
    registry.complete(old, Decision::Done);
    registry.edit(&fleet, Edit::Cancel(vec![old.as_u128()]));
    assert_eq!(registry.pending.len(), 2);
    assert!(registry.pending[1].change == base("second"));
    registry.edit(
        &fleet,
        saved(
            &fleet,
            vec![DefaultChange::DefaultRunLocation("projectDirectory".into())],
        ),
    );
    assert_eq!(registry.pending.len(), 1);
    registry.edit(
        &fleet,
        saved(&fleet, vec![DefaultChange::WorktreeBase(None)]),
    );
    assert!(registry.pending.is_empty());
}

#[test]
fn conflicting_edits_stop_retrying_without_hiding_other_pending_settings() {
    let access = access();
    let (mut registry, mut fleet) = offline(&access);
    let id = fleet.online[0].1.1.connection_id();
    assert_eq!(
        registry.overview(&fleet, None)[&id]["git.example/app"]
            .offline
            .len(),
        1
    );
    registry.edit(
        &fleet,
        saved(
            &fleet,
            vec![
                base("new"),
                DefaultChange::DefaultRunLocation("newWorktree".into()),
            ],
        ),
    );
    fleet.online.push(online("peer", &access));
    let job = registry.jobs(&fleet).next().unwrap();
    registry.complete(job.id, Decision::Conflict);
    assert_eq!(registry.jobs(&fleet).count(), 1);
    let overview = registry.overview(&fleet, None);
    let status = &overview[&id]["git.example/app"];
    assert_eq!(status.conflicts, [job.id.as_u128()]);
    registry.edit(&fleet, Edit::Cancel(status.conflicts.clone()));
    assert_eq!(registry.pending.len(), 1);
    registry.edit(&fleet, Edit::Cancel(status.waiting.clone()));
    assert_eq!(registry.jobs(&fleet).count(), 0);
}

#[test]
fn replacement_registration_revocation_or_account_change_retires_the_queue() {
    let mut access = access();
    let (mut registry, mut fleet) = offline(&access);
    registry.edit(&fleet, saved(&fleet, vec![base("new")]));
    let mut swapped = online("peer", &access);
    swapped.0.owner.instance = Some("replacement".into());
    fleet.online.push(swapped);
    let mut changed = registry.clone();
    changed.reconcile(&fleet);
    assert!(changed.pending.is_empty());

    let mut changed = registry.clone();
    fleet.online.pop();
    fleet.account = "elsewhere";
    changed.reconcile(&fleet);
    assert!(changed.is_empty());

    let mut changed = registry.clone();
    changed.forget("peer");
    assert!(changed.pending.is_empty());
    let connections = fleet.online;
    access.verified_keys.insert("peer".into(), "new key".into());
    let fleet = Fleet {
        account: "account",
        access: &access,
        online: connections,
    };
    assert!(registry.overview(&fleet, None).is_empty());
    registry.reconcile(&fleet);
    assert!(registry.pending.is_empty());
}

#[test]
fn direct_origins_unseen_checkouts_and_superseded_picker_routes_cannot_enqueue() {
    let access = access();
    let (mut registry, mut fleet) = offline(&access);
    let mut origin = fleet.online[0].0.owner.clone();
    origin.route = Route::Direct("http://localhost:8080".into());
    assert!(Scope::verified("account", &origin, "home", &access).is_none());
    let stale = saved(&fleet, vec![base("stale")]);
    fleet.online[0] = online("home", &access);
    registry.edit(&fleet, stale);
    assert!(registry.pending.is_empty());
    registry.forget("peer");
    registry.edit(&fleet, saved(&fleet, vec![base("not-seen")]));
    assert!(registry.pending.is_empty());
}

#[test]
fn offline_locations_follow_the_current_machine_and_disappear_on_reconnect_or_removal() {
    let mut access = access();
    let mut label = desktop_account::MachineLabel {
        name: "Work laptop".into(),
        icon: Some("laptopcomputer".into()),
        server: Some("peer".into()),
    };
    access.labels.insert("peer".into(), label.clone());
    let (registry, mut fleet) = offline(&access);
    let restored: Registry =
        serde_json::from_slice(&serde_json::to_vec(&registry).unwrap()).unwrap();
    let id = fleet.online[0].1.1.connection_id();
    let overview = restored.overview(&fleet, None);
    let [row] = overview[&id]["git.example/app"].offline.as_ref() else {
        panic!("expected one offline checkout")
    };
    assert_eq!(row.name, "Work laptop");
    assert_eq!(row.icon.as_deref(), Some("laptopcomputer"));
    assert_eq!(row.server, "peer");
    assert_eq!(row.path, "/app");
    assert_eq!(row.project, "app");
    assert!(
        !serde_json::to_string(&restored)
            .unwrap()
            .contains("Work laptop")
    );

    let mut forgotten = restored.clone();
    forgotten.forget("peer");
    assert!(forgotten.overview(&fleet, None).is_empty());
    fleet.online.push(online("peer", &access));
    assert!(restored.overview(&fleet, None).is_empty());
    fleet.online.push(online("peer", &access));
    assert!(restored.overview(&fleet, None).is_empty());
    fleet.online.truncate(1);
    let connected = fleet.online;
    label.server = Some("new-server".into());
    access.labels.insert("peer".into(), label);
    let mut fleet = Fleet {
        access: &access,
        account: "account",
        online: connected,
    };
    assert!(restored.overview(&fleet, None).is_empty());
    fleet.account = "another";
    assert!(restored.overview(&fleet, None).is_empty());
}
