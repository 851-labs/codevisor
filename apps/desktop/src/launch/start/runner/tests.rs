use super::*;
use crate::launch::{Chat, files::StagedFile};
use desktop_core::Client;
use desktop_projects::{ProjectDirectory, Selection};

const DEVICE: &str = "runner";
const SANDBOX: &str = "sandbox";
const PROJECT: &str = "ab24c476-c5cb-48da-a001-000000000001";
const CLAIM: &str = "ab24c476-c5cb-48da-a001-000000000002";
const SESSION: &str = "ab24c476-c5cb-48da-a001-000000000003";
const MESSAGE: &str = "ab24c476-c5cb-48da-a001-000000000004";
const ACTION: &str = "ab24c476-c5cb-48da-a001-000000000005";
const WORKSPACE: &str = "ab24c476-c5cb-48da-a001-000000000006";
const CREATED: &str = "2026-12-23T12:00:00Z";

fn draft() -> Start {
    Start {
        worktree_attempt: desktop_projects::WorktreeAttempt::New,
        client: Client::new("http://localhost", None).unwrap(),
        guest: None,
        target: Target::Project(
            Selection {
                id: PROJECT.into(),
                name: "App".into(),
                new_worktree: false,
            },
            ProjectDirectory {
                path: "/src/App".into(),
                is_git: false,
            },
        ),
        machine: DEVICE.into(),
        chat: Chat {
            ids: Identity {
                project: PROJECT.into(),
                workspace: CLAIM.into(),
                worktree_retry: None,
                session: SESSION.into(),
                message: MESSAGE.into(),
                action: ACTION.into(),
                mode_action: Uuid::nil(),
                execution: None,
                progress: Progress::Starting,
            },
            text: "Fix the build\nDetails".into(),
            harness: "codex".into(),
            settings: BTreeMap::from([
                ("model".into(), "chosen".into()),
                ("effort".into(), "high".into()),
            ]),
        },
        model_field: Some("model".into()),
        files: Vec::new(),
        attachment_directory: Default::default(),
        goal: false,
        mode: None,
    }
}

fn checkout() -> Value {
    json!({
        "id":PROJECT, "name":"App", "createdAt":CREATED,
        "locations":[{"serverId":DEVICE,"folderPath":"/src/App","isGitRepository":true}]
    })
}

fn session() -> Value {
    json!({
        "id":SESSION, "serverId":DEVICE, "projectId":PROJECT, "workspaceId":WORKSPACE,
        "cwd":"/src/App", "harnessId":"codex", "title":"Original", "origin":"codevisor",
        "createdAt":CREATED, "configSelections":{"model":"chosen","effort":"high"}
    })
}

fn opened() -> Value {
    json!({
        "session":session(), "runtime":{"sessionId":SESSION,"configOptions":[]},
        "transcript":{"items":[],"eventCursor":0,"stateUpdates":[],"setupActivities":[],
            "hasMore":false,"hasNewer":false}
    })
}

fn navigation() -> Value {
    json!({
        "eventCursor":1, "projects":[checkout()], "sessions":[session()], "checkouts":[],
        "workspaces":[{"id":WORKSPACE,"serverId":DEVICE,"projectId":PROJECT,
            "name":"App","handle":WORKSPACE,"rootDirectory":"/src/App",
            "isArchived":false,"createdAt":CREATED,"mainSessionId":SESSION}],
        "panes":[{"id":SESSION,"workspaceId":WORKSPACE,"providerId":"codevisor","paneType":"chat",
            "resourceKind":"session","resourceId":SESSION,"title":"Renamed",
            "revision":7,"createdAt":CREATED}]
    })
}

#[test]
fn unsupported_actions_and_unresolved_or_mismatched_projects_fail_before_open() -> Result<()> {
    let invalid: [fn(&mut Start); 11] = [
        |request| request.goal = true,
        |request| request.mode = Some("plan".into()),
        |request| {
            request.files.push(StagedFile {
                id: Uuid::nil(),
                name: "notes".into(),
            })
        },
        |request| request.chat.harness = "other".into(),
        |request| request.chat.text = " ".into(),
        |request| request.chat.text = "\u{feff}".into(),
        |request| request.chat.text = "\u{1}".repeat(340_000),
        |request| request.chat.ids.session = "../other".into(),
        |request| request.target = Target::Scratch,
        |request| request.target = Target::Pending(request.target.selection().unwrap().clone()),
        |request| {
            if let Target::Project(selection, _) = &mut request.target {
                selection.new_worktree = true;
            }
        },
    ];
    for change in invalid {
        let mut start = draft();
        change(&mut start);
        assert!(Binding::for_start(&start, DEVICE, SANDBOX, Some(WORKSPACE)).is_err());
    }
    let start = draft();
    assert!(Binding::for_start(&start, "other", SANDBOX, Some(WORKSPACE)).is_err());
    let binding = Binding::for_start(&start, DEVICE, SANDBOX, Some(WORKSPACE))?;
    let mut wrong = checkout();
    wrong["locations"][0]["folderPath"] = json!("/src/app");
    assert!(
        binding
            .request(&start.chat.ids, &[serde_json::from_value(wrong)?])
            .is_err()
    );
    Ok(())
}

#[test]
fn guest_must_have_a_completed_claim_on_its_exact_sandbox_and_project() {
    let mut start = draft();
    start.guest = Some(crate::launch::sandbox::Guest {
        ready: desktop_machines::ReadySandbox {
            sandbox_id: SANDBOX.into(),
            device_id: DEVICE.into(),
            remote_project_id: PROJECT.into(),
        },
        model: None,
    });
    assert!(Binding::for_start(&start, DEVICE, SANDBOX, None).is_err());
    assert!(Binding::for_start(&start, DEVICE, SANDBOX, Some(WORKSPACE)).is_err());
    assert!(Binding::for_start(&start, DEVICE, "other", Some(CLAIM)).is_err());
    assert!(Binding::for_start(&start, DEVICE, SANDBOX, Some(CLAIM)).is_ok());
    start.guest.as_mut().unwrap().ready.remote_project_id = "other".into();
    assert!(Binding::for_start(&start, DEVICE, SANDBOX, Some(CLAIM)).is_err());
}

#[test]
fn restarting_rotates_the_entire_attempt_and_ignores_late_confirmation() -> Result<()> {
    let mut start = draft();
    let staged = Binding::for_start(&start, DEVICE, SANDBOX, Some(WORKSPACE))?;
    let original = start.chat.ids.clone();
    assert!(!start.chat.ids.reset_runner(&original));
    start.chat.ids.progress = Progress::Runner(staged.clone());
    let selected = start.chat.ids.clone();
    start.chat.ids.progress = Progress::Runner(Binding {
        opened: true,
        ..staged
    });
    assert!(!start.chat.ids.reset_runner(&selected));
    let opened = start.chat.ids.clone();
    assert!(start.chat.ids.reset_runner(&opened));
    assert!(start.chat.ids.pending_session().is_none());
    assert!(!start.chat.ids.configuration_bound());
    assert_ne!(start.chat.ids.session, SESSION);
    assert_ne!(start.chat.ids.workspace, CLAIM);
    assert_ne!(start.chat.ids.action, ACTION);
    assert_ne!(start.chat.ids.message, MESSAGE);
    assert!(!start.chat.ids.reset_runner(&opened));
    Ok(())
}

#[test]
fn unclaimed_workspace_is_staged_before_claim_and_replacement_requires_confirmation() -> Result<()>
{
    let mut start = draft();
    let binding = Binding::for_start(&start, DEVICE, SANDBOX, None)?;
    let projects = [serde_json::from_value(checkout())?];
    let body = binding.request(&start.chat.ids, &projects)?;
    assert_eq!(body["session"]["workspaceId"], CLAIM);
    assert_eq!(body["update"]["workspaceId"], CLAIM);
    start.chat.ids.progress = Progress::Runner(binding);
    assert!(Binding::for_start(&start, DEVICE, SANDBOX, None).is_ok());
    start.machine = "replacement".into();
    assert!(Binding::for_start(&start, "replacement", SANDBOX, None).is_err());
    assert!(Binding::for_start(&start, "replacement", SANDBOX, Some(WORKSPACE)).is_err());
    let confirmed = Binding::for_start(&start, "replacement", SANDBOX, Some(CLAIM))?;
    assert_eq!(confirmed.device, "replacement");
    assert_eq!(confirmed.workspace, CLAIM);
    assert_eq!(start.chat.ids.message, MESSAGE);
    assert!(confirmed.request(&start.chat.ids, &projects).is_err());
    Ok(())
}

#[test]
fn lost_open_response_reuses_the_staged_session_checkout_and_codex_settings() -> Result<()> {
    let mut start = draft();
    let binding = Binding::for_start(&start, DEVICE, SANDBOX, Some(WORKSPACE))?;
    let projects = [serde_json::from_value(checkout())?];
    let body = binding.request(&start.chat.ids, &projects)?;
    assert_eq!(
        body,
        json!({
            "project":{"id":PROJECT,"name":"App","folderPath":"/src/App",
                "origin":"codevisor","createdAt":CREATED},
            "session":{"id":SESSION,"projectId":PROJECT,"workspaceId":WORKSPACE,
                "harnessId":"codex","title":"Fix the build","origin":"codevisor",
                "deferAgentSession":true,"configSelections":{"model":"chosen","effort":"high"}},
            "update":{"title":"Fix the build","titleIntent":"fallback","harnessId":"codex",
                "workspaceId":WORKSPACE},
            "transcriptLimit":8
        })
    );
    start.chat.ids.progress = Progress::Runner(binding);
    let saved = serde_json::to_string(&start.chat.ids)?;
    let mut retry = draft();
    retry.chat.ids = serde_json::from_str(&saved)?;
    retry.chat.ids.begin();
    assert!(retry.chat.ids.runner_staged());
    assert_eq!(retry.chat.ids.runner_config(), Some(&start.chat.settings));
    assert!(!retry.chat.ids.created());
    assert_eq!(retry.chat.ids.pending_session(), Some(SESSION));
    let binding = Binding::for_start(&retry, DEVICE, SANDBOX, Some(WORKSPACE))?;
    assert_eq!(binding.request(&retry.chat.ids, &projects)?, body);
    assert!(Binding::for_start(&retry, DEVICE, "other", Some(WORKSPACE)).is_err());
    assert!(Binding::for_start(&retry, DEVICE, SANDBOX, Some(CLAIM)).is_err());
    retry.chat.settings.insert("model".into(), "other".into());
    assert!(Binding::for_start(&retry, DEVICE, SANDBOX, Some(WORKSPACE)).is_err());
    Ok(())
}

#[test]
fn canonical_pane_and_sandbox_claim_survive_a_restart_without_recreating_the_chat() -> Result<()> {
    let start = draft();
    let binding = Binding::for_start(&start, DEVICE, SANDBOX, Some(WORKSPACE))?;
    let reply: Opened = serde_json::from_value(opened())?;
    let nav: Navigation = serde_json::from_value(navigation())?;
    let workspace = reply.workspace(&binding, &start.chat.ids)?;
    let pane = nav.pane(&binding, &start.chat.ids, workspace)?;
    let prepared = binding.complete(start, pane, false);
    assert_eq!(prepared.pane.id, SESSION);
    assert_eq!(prepared.pane.title, "Renamed");
    assert_eq!(prepared.pane.revision, 7);
    assert_eq!(prepared.pane.workspace_id, WORKSPACE);
    assert_eq!(prepared.delivery.session, SESSION);
    assert_eq!(prepared.delivery.message, MESSAGE);
    assert_eq!(prepared.delivery.action, ACTION);
    assert!(
        matches!(prepared.delivery.destination, Destination::Runner(device) if device == DEVICE)
    );

    let mut retry = draft();
    retry.chat.ids = serde_json::from_value(serde_json::to_value(&prepared.ids)?)?;
    assert!(retry.chat.ids.runner_staged() && retry.chat.ids.created());
    assert_eq!(retry.chat.ids.runner_config(), Some(&retry.chat.settings));
    assert_eq!(retry.chat.ids.workspace(), CLAIM);
    retry.target = Target::Pending(retry.target.selection().unwrap().clone());
    retry.chat.harness.clear();
    retry.chat.settings.clear();
    let saved = Binding::for_start(&retry, DEVICE, SANDBOX, Some(WORKSPACE))?;
    let request = saved.request(&retry.chat.ids, &[serde_json::from_value(checkout())?])?;
    assert!(request.get("project").is_none());
    assert_eq!(request["session"]["workspaceId"], WORKSPACE);
    assert_eq!(request["session"]["id"], SESSION);
    assert_eq!(
        request["session"]["configSelections"],
        json!({"model":"chosen","effort":"high"})
    );
    let mut response = opened();
    response["session"]["workspaceId"] = json!(CLAIM);
    assert!(
        serde_json::from_value::<Opened>(response)?
            .workspace(&saved, &retry.chat.ids)
            .is_err()
    );
    Ok(())
}

#[tokio::test]
async fn only_the_same_user_message_or_queue_entry_settles_a_lost_prompt_receipt() -> Result<()> {
    for (items, queue, received) in [
        (
            json!([{"sessionId":SESSION,"role":"user","messageId":MESSAGE}]),
            json!([]),
            true,
        ),
        (json!([]), json!([{"sessionId":SESSION,"id":MESSAGE}]), true),
        (
            json!([{"sessionId":SESSION,"role":"assistant","messageId":MESSAGE}]),
            json!([{"sessionId":SESSION,"id":ACTION}]),
            false,
        ),
        (
            json!([{"sessionId":SESSION,"role":"user","messageId":ACTION}]),
            json!([]),
            false,
        ),
    ] {
        let start = draft();
        let mut binding = Binding::for_start(&start, DEVICE, SANDBOX, Some(WORKSPACE))?;
        binding.opened = true;
        let mut response = opened();
        response["transcript"]["items"] = items;
        response["transcript"]["eventCursor"] = json!(4);
        let reply: Opened = serde_json::from_value(response)?;
        let nav: Navigation = serde_json::from_value(navigation())?;
        let ids = &start.chat.ids;
        let pane = nav.pane(&binding, ids, reply.workspace(&binding, ids)?)?;
        let client = start.client.clone();
        let queue: Vec<history::Queued> = serde_json::from_value(queue)?;
        let confirmed = reply.transcript.received(&client, "", ids, &queue).await?;
        let prepared = binding.complete(start, pane, confirmed);
        if received {
            assert!(matches!(
                prepared.delivery.destination,
                Destination::Received
            ));
            assert!(prepared.delivery.send(client).await?.is_none());
        } else {
            assert!(matches!(
                prepared.delivery.destination,
                Destination::Runner(_)
            ));
        }
    }
    Ok(())
}

#[test]
fn different_chat_checkout_runtime_or_codex_settings_cannot_redirect_delivery() -> Result<()> {
    let start = draft();
    let binding = Binding::for_start(&start, DEVICE, SANDBOX, Some(WORKSPACE))?;
    for (field, value) in [
        ("id", json!(SESSION.to_uppercase())),
        ("serverId", json!("other")),
        ("projectId", json!(CLAIM)),
        ("workspaceId", json!("invalid")),
        ("cwd", json!("/src/app")),
        ("harnessId", json!("other")),
        ("configSelections", json!({"model":"different"})),
        ("worktreeName", json!("work")),
        ("isArchived", json!(true)),
    ] {
        let mut response = opened();
        response["session"][field] = value;
        let reply: Opened = serde_json::from_value(response)?;
        assert!(
            reply.workspace(&binding, &start.chat.ids).is_err(),
            "{field}"
        );
    }
    let mut response = opened();
    response["runtime"]["sessionId"] = json!(CLAIM);
    let reply: Opened = serde_json::from_value(response)?;
    assert!(reply.workspace(&binding, &start.chat.ids).is_err());
    Ok(())
}

#[tokio::test]
async fn another_chats_queue_or_history_cannot_acknowledge_a_saved_message() -> Result<()> {
    let start = draft();
    for (queue_chat, item_chat) in [(CLAIM, SESSION), (SESSION, CLAIM)] {
        let queue = serde_json::from_value::<Vec<history::Queued>>(json!([
            {"sessionId":queue_chat,"id":MESSAGE}
        ]))?;
        let mut reply = opened();
        reply["transcript"]["items"] = json!([
            {"sessionId":item_chat,"role":"user","messageId":MESSAGE}
        ]);
        let reply: Opened = serde_json::from_value(reply)?;
        let result = reply
            .transcript
            .received(&start.client, "", &start.chat.ids, &queue)
            .await;
        assert!(result.is_err());
    }
    Ok(())
}

#[test]
fn navigation_must_confirm_the_same_checkout_workspace_and_a_unique_bound_pane() -> Result<()> {
    let start = draft();
    let binding = Binding::for_start(&start, DEVICE, SANDBOX, Some(WORKSPACE))?;
    for (path, value) in [
        ("/projects/0/locations/0/folderPath", json!("/src/app")),
        ("/workspaces/0/serverId", json!("other")),
        ("/workspaces/0/projectId", json!(CLAIM)),
        ("/workspaces/0/rootDirectory", json!("/other")),
        ("/sessions/0/workspaceId", json!(CLAIM)),
        ("/panes/0/workspaceId", json!(CLAIM)),
        ("/panes/0/id", json!(CLAIM)),
        ("/panes/0/resourceId", json!(SESSION.to_uppercase())),
        ("/panes/0/paneType", json!("terminal")),
        ("/panes", json!([])),
        (
            "/panes",
            json!([navigation()["panes"][0], navigation()["panes"][0]]),
        ),
    ] {
        let mut nav = navigation();
        *nav.pointer_mut(path).unwrap() = value;
        let nav: Navigation = serde_json::from_value(nav)?;
        assert!(
            nav.pane(&binding, &start.chat.ids, WORKSPACE).is_err(),
            "{path}"
        );
    }
    Ok(())
}
