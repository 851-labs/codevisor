use super::{InspectorEvent, tail};
use crate::sidebar::{
    InspectorClients,
    data::{Background, Command, Job, Transcript},
};
use desktop_core::Client;
use serde_json::{from_value, json};

#[test]
fn task_output_and_controls_follow_the_origin_even_with_identical_ids() {
    let workspace = Client::new("http://127.0.0.1:9101", None).unwrap();
    let chat = Client::new("http://127.0.0.1:9102", None).unwrap();
    let main = Client::new("http://127.0.0.1:9103", None).unwrap();
    let mut clients = InspectorClients::new(workspace.clone(), chat.clone());
    let task: Background =
        from_value(json!({"id":"x","description":"Task","status":"running"})).unwrap();
    let command: Command = from_value(json!({
        "taskId":"x", "sessionId":"same", "description":"Task", "command":"build",
        "machine":{"machineId":"peer","name":"Peer"}
    }))
    .unwrap();
    let job: Job = from_value(json!({
        "jobId":"x","description":"Job","state":"running","elapsedMs":0,
        "running":[],"logs":[],"outputPath":"log"
    }))
    .unwrap();

    assert!(clients.task_route().is_none());
    assert!(clients.replace_tasks(Some((main.clone(), "same".into()))));
    let background = task.key(clients.task_route().unwrap());
    for (key, path, owner) in [
        (background.clone(), "/v1/sessions/same/tasks/x", &main),
        (
            command.key("same"),
            "/v1/workspaces/same/exec-tasks/x",
            &workspace,
        ),
        (job.key(), "/v1/jobs/x", &chat),
    ] {
        assert_eq!(key.path, path);
        assert_eq!(
            clients.client(&key.scope).unwrap().connection_id(),
            owner.connection_id()
        );
    }
    assert!(!clients.replace_tasks(Some((main.clone(), "same".into()))));
    assert!(clients.replace_tasks(Some((chat.clone(), "same".into()))));
    assert!(clients.client(&background.scope).is_none());
    let agent = task.key(clients.task_route().unwrap());
    assert_eq!(
        clients.client(&agent.scope).unwrap().connection_id(),
        chat.connection_id()
    );
    assert!(clients.replace_tasks(Some((chat, "other".into()))));
    assert!(clients.client(&agent.scope).is_none());
    let changed = task.key(clients.task_route().unwrap());
    assert!(clients.replace_tasks(None));
    assert!(clients.client(&changed.scope).is_none());
}

#[test]
fn runner_tasks_keep_tool_links_but_cannot_fetch_output_or_stop_work() {
    let transcript = || {
        from_value::<Transcript>(json!({
        "backgroundTasks": [
            {"id":"job", "description":"Build", "status":"running", "toolUseId":"call-1","hasOutput":true,"canStop":false},
            {"id":"unlinked", "description":"Watch", "status":"running","hasOutput":null,"canStop":true}
        ]
    }))
    .unwrap()
    };
    let client = Client::new("http://127.0.0.1:9101", None).unwrap();
    let mut clients = InspectorClients::from(client.clone());
    clients.replace_tasks(Some((client, "main".into())));
    let route = clients.task_route().unwrap();
    let server = transcript().tasks(false);
    let linked = server[0].controls();
    let unlinked = server[1].controls();
    assert!(linked.output && !linked.stop);
    assert!(!unlinked.output && unlinked.stop);
    let runner = transcript().tasks(true);
    for tasks in [&server, &runner] {
        assert_eq!(
            tasks[0].destination(route),
            Some(InspectorEvent::ShowInChat {
                session_id: "main".into(),
                tool_use_id: "call-1".into()
            })
        );
        assert_eq!(tasks[1].destination(route), None);
    }
    for task in runner {
        let controls = task.controls();
        assert!(!controls.output && !controls.stop);
    }
}

#[test]
fn tail_preserves_complete_characters() {
    assert_eq!(tail("日志 42", 5), " 42");
    assert_eq!(tail("short", 20), "short");
}
