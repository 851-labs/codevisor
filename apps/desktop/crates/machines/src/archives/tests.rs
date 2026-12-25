use super::*;
use serde_json::{Value, json};

fn session() -> CloudSession {
    CloudSession::new("https://cloud.invalid", "test").unwrap()
}

fn archive(extra: Value) -> Sandbox {
    let mut payload = json!({
        "id": "old", "name": "Sandbox name", "workspaceName":"Saved notes",
        "projectId":"project", "profileId":"profile", "workspaceId":"WORK",
        "state":"archived","keptInCloud":true,"cloudRecovery":true,
        "provider":"daytona","createdOn":"codevisor-cloud","createdAt":"2026-01-01T00:00:00Z",
        "archivedAt":"2026-01-02T00:00:00Z"
    });
    payload
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    let mut parsed: Sandbox = serde_json::from_value(payload).unwrap();
    parsed.source = Source::Cloud;
    parsed
}

fn records(records: Vec<Sandbox>) -> Vec<CloudArchive> {
    session().collect_archives(records, HashMap::new())
}

#[test]
fn kept_archives_bind_the_cloud_login_and_exact_reviewed_record() {
    let session = session();
    let item = archive(json!({}));
    let other = CloudSession::new("https://cloud.invalid", "test").unwrap();
    let kept = session
        .collect_archives(vec![item.clone()], HashMap::new())
        .pop()
        .unwrap();
    assert_eq!(kept.id(), "old");
    assert_eq!(kept.workspace_id(), "work");
    assert_eq!(kept.title(), "Saved notes");
    assert_eq!(kept.archived_at(), "2026-01-02T00:00:00Z");
    assert!(kept.belongs_to(&session.clone()));
    assert!(!kept.belongs_to(&other));
    assert!(kept.resolve(&session, std::slice::from_ref(&item)));
    assert!(!kept.resolve(&other, &[item]));
    assert!(!kept.resolve(&session, &[]));
    assert!(kept.same_archive(&kept.clone()));
}

#[test]
fn local_and_unkept_records_and_unrelated_agents_do_not_publish() {
    for extra in [
        json!({"keptInCloud":false}),
        json!({"state":"ready"}),
        json!({"workspaceId":null}),
        json!({"projectId":".."}),
        json!({"agentId":"bot"}),
        json!({"provider":"tart"}),
        json!({"createdOn":"elsewhere"}),
        json!({"id":"../path"}),
    ] {
        assert!(records(vec![archive(extra)]).is_empty());
    }
    let mut item = archive(json!({}));
    item.source = Source::Server;
    assert!(records(vec![item]).is_empty());
}

#[test]
fn an_existing_workspace_or_duplicate_id_cannot_be_restored_twice() {
    let old = archive(json!({}));
    for newer in [
        json!({"id":"other","state":"creating","workspaceId":"work"}),
        json!({"id":"other","workspaceId":"work"}),
        json!({"workspaceId":"different"}),
    ] {
        let all = vec![old.clone(), archive(newer)];
        assert!(!old.unique_archive(&all));
        assert!(records(all).is_empty());
    }
}

#[test]
fn reviewed_target_includes_placement_but_ignores_routine_activity() {
    let old = archive(json!({}));
    for extra in [
        json!({"createdAt":"later"}),
        json!({"profileId":"elsewhere"}),
        json!({"projectId":"new-project"}),
        json!({"projectName":"Replacement"}),
        json!({"repoUrl":"https://example.invalid/other.git"}),
        json!({"workspaceId":"new-workspace"}),
        json!({"machineId":"replacement"}),
        json!({"deviceId":"new-device"}),
        json!({"accountId":"other"}),
        json!({"cloudRecovery":false}),
        json!({"archivedAt":"later"}),
        json!({"hasSavedChats":true}),
        json!({"state":"creating"}),
        json!({"power":"paused"}),
    ] {
        let current = archive(extra);
        assert!(!old.matches_review(&current));
        assert!(!old.unique_archive(&[current]));
    }
    assert!(old.matches_review(&archive(json!({"lastActiveAt":"later", "steps":[]}))));
}

#[test]
fn restore_uses_only_reviewed_keys_and_checks_the_returned_workspace() {
    let old = archive(json!({}));
    let request = serde_json::to_value(old.restore_request().unwrap()).unwrap();
    assert_eq!(
        request,
        json!({"restoreFrom":"old","profileId":"profile","projectId":"project"})
    );
    let mut created = archive(json!({
        "id":"new", "workspaceId":"work", "state":"creating", "restoreFrom":"old", "restoresWorkspace":true
    }));
    assert!(old.accepts_restore(&created));
    created.repo_url = Some("https://example.invalid/other.git".into());
    assert!(!old.accepts_restore(&created));
    created.repo_url = None;
    created.cloud_recovery = false;
    assert!(!old.accepts_restore(&created));
    created.cloud_recovery = true;
    created.workspace_id = Some("other".into());
    assert!(!old.accepts_restore(&created));
    created.workspace_id = old.workspace_id.clone();
    created.restore_from = Some("other".into());
    assert!(!old.accepts_restore(&created));
    created.restore_from = Some(old.id.clone());
    created.restores_workspace = false;
    assert!(!old.accepts_restore(&created));
    for change in [
        json!({"cloudRecovery":false}),
        json!({"placeholderPending":true}),
        json!({"profileId":" "}),
    ] {
        assert!(archive(change).restore_request().is_err());
    }
}

#[test]
fn only_unambiguous_project_labels_supplement_cloud_records() {
    let response: Projects = serde_json::from_value(json!({"projects":[
        {"id":"A","name":"Garden","machineId":"alpha"},
        {"id":"B","name":"Existing","machineId":"beta"},
        {"id":"project","name":"Notes","machineId":"alpha"},
        {"id":"project","name":"Other","machineId":"beta"}
    ]}))
    .unwrap();
    let project_names = response.names();
    let items = session().collect_archives(
        vec![
            archive(json!({"id":"a","workspaceId":"one","projectId":"A"})),
            archive(json!({"id":"b","workspaceId":"two","projectId":"B","projectName":"Saved"})),
            archive(json!({"id":"c","workspaceId":"three","workspaceName":" "})),
        ],
        project_names,
    );
    assert_eq!(items[0].project(), Some("Garden"));
    assert_eq!(items[1].project(), Some("Saved"));
    assert_eq!(items[2].project(), None);
    assert_eq!(items[2].title(), "Sandbox name");
}

#[test]
fn opening_an_archive_respects_the_statement_and_rechecks_the_saved_copy() {
    let login = session();
    let records = vec![archive(json!({}))];
    let kept = login
        .collect_archives(records.clone(), HashMap::new())
        .pop()
        .unwrap();
    let agreed = Consent {
        agreed: true,
        statement_version: Consent::VERSION,
    };
    for statement_version in [Consent::VERSION, Consent::VERSION + 1] {
        let review = Consent {
            agreed: false,
            statement_version,
        };
        assert_eq!(
            kept.destination(Some(&login), &records, Some(&review)),
            Open::Review
        );
    }
    assert_eq!(
        kept.destination(Some(&login), &records, Some(&agreed)),
        Open::Details
    );
    assert_eq!(
        kept.destination(Some(&login), &records, None),
        Open::Unavailable
    );
    assert_eq!(
        kept.destination(None, &records, Some(&agreed)),
        Open::Unavailable
    );
    assert_eq!(
        kept.destination(Some(&session()), &records, Some(&agreed)),
        Open::Unavailable
    );
    assert_eq!(
        kept.destination(Some(&login), &[], Some(&agreed)),
        Open::Unavailable
    );
}
