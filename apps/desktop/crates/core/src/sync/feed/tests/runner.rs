use super::*;

const PROJECT: &str = "95a20f5a-9c8d-4bd6-a8b7-4e22184ac204";
const WORKSPACE: &str = "a25734ac-64e8-43ea-87dd-0eee057ac972";
const CHAT: &str = "61E36D7C-37AC-4481-AB40-AC3F00161A36";

fn runner_info() -> Value {
    json!({
        "id":"device","cloudDeviceId":"device","kind":"remote","platform":"linux",
        "name":"Linux sandbox","version":"1",
        "features":["canonical-chat-v1","session-event-stream-v1","transcript-pagination-v1"]
    })
}

fn runner_snapshot(cursor: u64, present: bool) -> Value {
    let mut nav = json!({
        "eventCursor":cursor,
        "projects":[{"id":PROJECT,"name":"Repo","locations":[{"serverId":"device","folderPath":"/repo"}]}],
        "workspaces":[],"panes":[],"sessions":[],"checkouts":[]
    });
    if present {
        nav["workspaces"] = json!([{
            "id":WORKSPACE,"mainSessionId":CHAT,"serverId":"device","projectId":PROJECT,
            "name":"A chat","handle":WORKSPACE,"rootDirectory":"/repo","createdAt":"now","isArchived":false
        }]);
        nav["sessions"] = json!([{
            "id":CHAT,"workspaceId":WORKSPACE,"projectId":PROJECT,"serverId":"device",
            "harnessId":"codex","title":"A chat","createdAt":"now"
        }]);
        nav["panes"] = json!([{
            "id":CHAT,"providerId":"codevisor","paneType":"chat","workspaceId":WORKSPACE,
            "resourceId":CHAT,"resourceKind":"session","revision":1,"createdAt":"now","title":"A chat"
        }]);
    }
    nav
}

fn frame(mut snapshot: Value) -> Value {
    snapshot["deleted"] = json!([]);
    json!({"kind":"navigation.changed","serverId":"device","id":snapshot["eventCursor"],"payload":snapshot})
}

fn runner<const N: usize>(steps: [Step; N]) -> (Feed, impl Future<Output = ()>) {
    let mut client = Client::remote("http://127.0.0.1:31415", "relay".into()).unwrap();
    client.bind_cloud_sandbox("device", "sandbox").unwrap();
    let machine = client
        .confirm_identity(Some("device"), runner_info())
        .unwrap();
    script_with_identity(client.identity_for(&machine), steps)
}

#[tokio::test]
async fn runner_follows_an_empty_workspace_through_first_chat_and_removal() {
    let frames = vec![
        json!({"kind":"keepalive","id":1,"serverId":"device"}),
        frame(runner_snapshot(7, true)),
        frame(runner_snapshot(13, false)),
        json!({"kind":"keepalive","id":13,"serverId":"other"}),
    ];
    let (mut feed, task) = runner([
        Info(runner_info()),
        Data(runner_snapshot(1, false)),
        Info(runner_info()),
        Open(1, frames),
        Info(runner_info()),
    ]);
    let observe = async {
        let Some(Update::Snapshot(machine, mut nav)) = feed.updates.recv().await else {
            panic!()
        };
        assert!(machine.machine_id.is_none());
        assert!(nav.sessions.is_empty());
        for cursor in [7, 13] {
            let Some(Update::Delta(delta)) = feed.updates.recv().await else {
                panic!()
            };
            nav.apply(*delta);
            assert_eq!(nav.event_cursor, cursor);
            assert_eq!(nav.session(CHAT).is_some(), cursor == 7);
            assert_eq!(nav.workspace(WORKSPACE).is_some(), cursor == 7);
            assert_eq!(nav.pane(CHAT).is_some(), cursor == 7);
            assert_eq!(nav.projects[0].id, PROJECT);
        }
        rejected(&mut feed).await;
    };
    tokio::join!(observe, task);
}

#[tokio::test]
async fn runner_does_not_present_host_account_notices_or_query_desktop_features() {
    let frames = vec![
        json!({"kind":"harness.notice","id":2,"serverId":"device","payload":{"id":"n1","message":"Check your account."}}),
        json!({"kind":"server.features.updated","id":3,"serverId":"device","payload":{}}),
        json!({"kind":"keepalive","id":3,"serverId":"other"}),
    ];
    let (mut feed, task) = runner([
        Info(runner_info()),
        Data(runner_snapshot(1, false)),
        Info(runner_info()),
        Open(1, frames),
        Info(runner_info()),
    ]);
    task.await;
    assert!(matches!(
        feed.updates.recv().await,
        Some(Update::Snapshot(..))
    ));
    rejected(&mut feed).await;
}

#[tokio::test]
async fn runner_rejects_foreign_content_before_open_and_after_upgrade() {
    let mut wrong = runner_snapshot(3, true);
    wrong["sessions"][0]["serverId"] = json!("other");
    let (mut feed, task) = runner([Info(runner_info()), Data(wrong.clone())]);
    task.await;
    rejected(&mut feed).await;
    let (mut feed, task) = runner([
        Info(runner_info()),
        Data(runner_snapshot(1, false)),
        Info(runner_info()),
        Open(1, vec![frame(wrong)]),
        Info(runner_info()),
    ]);
    task.await;
    assert!(matches!(
        feed.updates.recv().await,
        Some(Update::Snapshot(..))
    ));
    rejected(&mut feed).await;
}

#[tokio::test]
async fn runner_reload_revalidates_device_and_server_kind() {
    let mut changed = runner_info();
    changed["machineId"] = json!("another-install");
    let (mut feed, task) = runner([
        Info(runner_info()),
        Data(runner_snapshot(1, true)),
        Info(runner_info()),
        Open(
            1,
            vec![json!({"serverId":"device","id":2,"kind":"snapshot_required"})],
        ),
        Info(runner_info()),
        Info(changed),
    ]);
    let observe = async {
        assert!(matches!(
            feed.updates.recv().await,
            Some(Update::Snapshot(..))
        ));
        assert!(matches!(
            feed.updates.recv().await,
            Some(Update::Offline(..))
        ));
        feed.reload.send(()).await.unwrap();
        rejected(&mut feed).await;
    };
    tokio::join!(observe, task);
}

#[test]
fn runner_shape_excludes_mixed_checkouts_and_injected_panes() {
    let original = runner_snapshot(42, true);
    let valid = |data| {
        serde_json::from_value::<Navigation>(data)
            .unwrap()
            .validate_runner("device")
            .is_ok()
    };
    assert!(valid(original.clone()));
    for (path, foreign) in [
        ("/projects/0/locations/0/serverId", json!("peer")),
        ("/projects/0/locations/0/folderPath", json!("/root/../repo")),
        ("/workspaces/0/serverId", json!("peer")),
        ("/workspaces/0/mainSessionId", json!(PROJECT)),
        ("/sessions/0/workspaceId", json!(PROJECT)),
        ("/sessions/0/harnessId", json!("other")),
        ("/panes/0/resourceId", json!(WORKSPACE)),
        ("/panes/0/paneType", json!("terminal")),
    ] {
        let mut edited = original.clone();
        *edited.pointer_mut(path).unwrap() = foreign;
        assert!(!valid(edited), "{path}");
    }
    let mut duplicate = original;
    for key in ["sessions", "panes"] {
        let mut entry = duplicate[key][0].clone();
        entry["id"] = json!(CHAT.to_lowercase());
        duplicate[key].as_array_mut().unwrap().push(entry);
    }
    assert!(!valid(duplicate));
}
