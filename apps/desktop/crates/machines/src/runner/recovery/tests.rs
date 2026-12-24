use super::*;
use crate::sandbox_api::Source;
use serde_json::{Value, from_value, json};

fn route() -> RunnerRecovery {
    RunnerRecovery {
        sandbox: "box".into(),
        device: "before".into(),
        public_key: "original".into(),
        provider: "daytona".into(),
        project: "managed".into(),
        workspace: "work".into(),
    }
}

fn record(patch: Value) -> Sandbox {
    let mut raw = json!({
        "id":"box", "name":"A", "state":"ready", "createdAt":"now", "createdOn":"codevisor-cloud",
        "deviceId":"after", "previousDeviceIds":["before"], "machineId":"cloud:after",
        "workspaceId":"work", "projectId":"source", "provider":"daytona", "platform":"linux",
        "runner":{"projectId":"managed","accountId":"acct"}
    });
    raw.as_object_mut()
        .unwrap()
        .extend(patch.as_object().unwrap().clone());
    let mut record: Sandbox = from_value(raw).unwrap();
    record.source = Source::Cloud;
    record
}

fn machine(device: &str, key: &str) -> Value {
    json!({"deviceId":device,"name":"A","publicKey":key, "online":true,"tunnel":{},
        "ephemeral":{"provider":"daytona","ownerDeviceId":"codevisor-cloud"}})
}

fn presence(machines: Vec<Value>) -> Presence {
    let presence: Presence = from_value(json!({"machines":machines})).unwrap();
    presence.validate().unwrap();
    presence
}

#[test]
fn placement_survives_provisioning_but_excludes_retired_and_reassigned_sandboxes() {
    let route = route();
    for state in ["creating", "bootstrapping", "syncing", "cloning", "ready"] {
        let row = record(json!({"state":state,"deviceId":null,"replacingDevice":"before"}));
        assert!(route.placement(&[row]).is_some());
    }
    for patch in [
        json!({"state":"archived"}),
        json!({"archivedAt":"today"}),
        json!({"state":"failed"}),
        json!({"state":"destroying"}),
        json!({"power":"paused"}),
        json!({"provider":"modal"}),
        json!({"createdOn":"other"}),
        json!({"agent":{}}),
        json!({"agentId":"bot"}),
        json!({"runner":{"projectId":"new"}}),
        json!({"workspaceId":"elsewhere"}),
        json!({"remoteProjectId":"other"}),
    ] {
        assert!(
            route.placement(&[record(patch.clone())]).is_none(),
            "{patch}"
        );
    }
}

#[test]
fn ambiguous_sandbox_device_or_workspace_invalidates_the_route() {
    for patch in [
        json!({}),
        json!({"id":"box2","deviceId":"elsewhere"}),
        json!({"id":"box2","workspaceId":"other"}),
    ] {
        assert!(
            route()
                .placement(&[record(json!({})), record(patch)])
                .is_none()
        );
    }
}

#[test]
fn same_device_requires_the_original_public_key() {
    let row =
        record(json!({"deviceId":"before","machineId":"cloud:before","previousDeviceIds":[]}));
    let locate = |key| {
        route()
            .target(&row, &presence(vec![machine("before", key)]))
            .unwrap()
    };
    assert!(matches!(locate("original"),RunnerLocation::Ready(target) if target.device=="before"));
    assert!(matches!(locate("changed"), RunnerLocation::Removed));
}

#[test]
fn replacement_requires_history_and_removal_of_the_original_registration() {
    let route = route();
    let next = machine("after", "new");
    let both = presence(vec![next.clone(), machine("before", "original")]);
    let row = record(json!({}));
    assert!(matches!(
        route.target(&row, &both).unwrap(),
        RunnerLocation::Waiting
    ));
    let current = presence(vec![next]);
    for previous in [
        json!([]),
        json!(["other"]),
        json!(["before", "after"]),
        json!(["before", "before"]),
    ] {
        let invalid = record(json!({"previousDeviceIds":previous}));
        assert!(matches!(
            route.target(&invalid, &current).unwrap(),
            RunnerLocation::Removed
        ));
    }
    assert!(
        matches!(route.target(&row,&current).unwrap(),RunnerLocation::Ready(target) if target.device=="after" && target.public_key=="new")
    );
}

#[test]
fn temporary_registration_gaps_wait_but_invalid_origins_are_rejected() {
    let row = record(json!({}));
    let locate = |list| route().target(&row, &presence(list));
    assert!(matches!(locate(vec![]).unwrap(), RunnerLocation::Waiting));
    for key in ["online", "tunnel", "publicKey"] {
        let mut device = machine("after", "new");
        device[key] = if key == "online" {
            json!(false)
        } else {
            Value::Null
        };
        assert!(matches!(
            locate(vec![device]).unwrap(),
            RunnerLocation::Waiting
        ));
    }
    for key in ["provider", "ownerDeviceId"] {
        let mut device = machine("after", "new");
        device["ephemeral"][key] = json!("changed");
        assert!(locate(vec![device]).is_err());
    }
}

#[test]
fn only_the_original_key_or_an_exact_review_allows_a_return() {
    let route = route();
    let find = |row: &Sandbox, device, key| {
        let RunnerLocation::Ready(target) = route
            .target(row, &presence(vec![machine(device, key)]))
            .unwrap()
        else {
            panic!()
        };
        target
    };
    let original =
        record(json!({"deviceId":"before","machineId":"cloud:before","previousDeviceIds":[]}));
    let mut old = find(&original, "before", "original");
    assert!(route.may_resume(&old, None).unwrap());
    old.public_key = "changed".into();
    assert!(route.may_resume(&old, None).is_err());
    let replacement = find(&record(json!({})), "after", "new");
    assert!(!route.may_resume(&replacement, None).unwrap());
    assert!(route.may_resume(&replacement, Some(&replacement)).unwrap());
    let another = find(&record(json!({"createdAt":"later"})), "after", "new");
    assert!(route.may_resume(&another, Some(&replacement)).is_err());
    let next = find(
        &record(
            json!({"deviceId":"next","machineId":"cloud:next","previousDeviceIds":["before","after"]}),
        ),
        "next",
        "last",
    );
    assert!(route.may_resume(&next, Some(&replacement)).is_err());
}

#[test]
fn reviewed_target_binds_account_key_and_creation() {
    let target = |patch, key| {
        let RunnerLocation::Ready(value) = route()
            .target(&record(patch), &presence(vec![machine("after", key)]))
            .unwrap()
        else {
            panic!()
        };
        value
    };
    let expected = target(json!({}), "new");
    assert!(expected == target(json!({}), "new"));
    assert!(expected != target(json!({}), "changed"));
    assert!(expected != target(json!({"createdAt":"later"}), "new"));
    assert!(
        expected
            != target(
                json!({"runner":{"projectId":"managed","accountId":"other"}}),
                "new"
            )
    );
}
