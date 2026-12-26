use super::*;

fn drag_origin() -> std::sync::Arc<desktop_core::Client> {
    let client = desktop_core::Client::new("http://127.0.0.1:9", None).unwrap();
    let machine = serde_json::from_value(serde_json::json!({
        "id":"server","name":"Work","platform":"linux","version":"1","machineId":"local"
    }))
    .unwrap();
    client.bind_local(&machine).unwrap();
    std::sync::Arc::new(client)
}

#[test]
fn dragging_a_path_cannot_target_another_machine_or_a_managed_terminal() {
    let owner = drag_origin();
    let path = "/w/team docs";
    let folder = desktop_core::WorkspaceFile::new(&owner, path, "team docs", true).unwrap();
    let local = Session::new(owner.as_ref().clone(), "tab".into(), "/w".into());
    assert_eq!(local.workspace_path(&folder), Some(path));
    let replacement = Session::new(drag_origin().as_ref().clone(), "tab".into(), "/w".into());
    assert_eq!(replacement.workspace_path(&folder), None);
    let managed = Session::managed(
        owner.as_ref().clone(),
        HarnessTerminal::SignIn {
            key: None,
            terminal_id: "sign-in".into(),
        },
    );
    assert_eq!(managed.workspace_path(&folder), None);
    drop(owner);
    assert_eq!(local.workspace_path(&folder), None);
}

fn client() -> Client {
    Client::new("http://127.0.0.1:9", None).unwrap()
}

#[test]
fn close_and_attach_need_a_valid_opaque_identity() {
    for key in [
        "",
        " ",
        ".",
        "..",
        " pane",
        "pane ",
        "a\0b",
        "a\nb",
        "harness-lifecycle:codex",
        "HARNESS-LIFECYCLE:code",
    ] {
        assert!(
            Session::new(client(), key.into(), String::new())
                .validate()
                .is_err(),
            "{key:?}"
        );
    }
    assert!(
        Session::new(client(), "Session:Pane A/+%?#".into(), String::new())
            .validate()
            .is_ok()
    );
    let mut current = Created::for_id("terminal-1".into());
    assert!(current.validate().is_ok());
    current.websocket_path = "/v1/terminals/b/socket".into();
    assert!(current.validate().is_err());
    for id in ["a/b", "a%2fb", "..", "a?", "a#x", "", "x&socket", " a"] {
        assert!(Created::for_id(id.into()).validate().is_err());
    }
}

#[test]
fn a_replacement_never_inherits_the_previous_cursor() {
    let s = Session::new(client(), "one".into(), String::new());
    let mut prior = Created::for_id("A".into());
    prior.next_output_seq = 27;
    let head = Created::for_id("A".into());
    assert_eq!(
        s.accept(Some(&prior), Some(head)).unwrap().next_output_seq,
        27
    );
    let changed = s
        .accept(Some(&prior), Some(Created::for_id("B".into())))
        .unwrap_err()
        .downcast::<Changed>()
        .unwrap();
    assert_eq!(changed.0.unwrap().next_output_seq, 1);
    assert!(
        s.accept(Some(&prior), None)
            .unwrap_err()
            .downcast::<Changed>()
            .unwrap()
            .0
            .is_none()
    );
}

#[test]
fn missing_shell_errors_must_name_the_requested_key() {
    let s = Session::new(client(), "pane".into(), String::new());
    let missing = |code: u16, message: &str| {
        s.missing(
            &ServerError {
                status: code.try_into().unwrap(),
                message: message.to_owned(),
            }
            .into(),
        )
    };
    assert!(missing(500, "No terminal registered for session: pane"));
    assert!(!missing(500, "No terminal registered for session: other"));
    assert!(!missing(403, "No terminal registered for session: pane"));
    assert!(!missing(404, ""));
}

#[tokio::test]
async fn managed_terminals_never_create_or_stop_a_shell() {
    for terminal in [
        HarnessTerminal::Installation {
            key: "harness-lifecycle:h".into(),
            terminal_id: "shell".into(),
        },
        HarnessTerminal::SignIn {
            key: Some("key".into()),
            terminal_id: "shell".into(),
        },
        HarnessTerminal::SignIn {
            key: None,
            terminal_id: "shell".into(),
        },
    ] {
        let installer = matches!(terminal, HarnessTerminal::Installation { .. });
        let session = Session::managed(client(), terminal);
        assert!(session.validate().is_ok());
        assert!(!session.owned());
        assert_eq!(session.output_only(), installer);
        session.stop(false).await.unwrap();
        session.stop(true).await.unwrap();
        assert!(
            session
                .fresh(None)
                .open(Size { cols: 80, rows: 24 })
                .await
                .is_err()
        );
    }
}

#[test]
fn sign_in_cannot_take_control_of_installation_output() {
    let session = Session::managed(
        client(),
        HarnessTerminal::SignIn {
            key: Some("HARNESS-lifecycle:h".into()),
            terminal_id: "shell".into(),
        },
    );
    assert!(session.validate().is_err());
}

#[tokio::test]
async fn closing_waits_for_in_flight_attachments_and_pins_the_old_binding() {
    let original = Session::new(client(), "pane".into(), String::new());
    assert!(original.is_unbound());
    let mut guard = original.binding.lock().await;
    assert!(!original.is_unbound());
    let captured = original.clone();
    *guard = Some(Created::for_id("a".into()));
    drop(guard);
    assert!(captured.same_binding(&original));
    assert!(!captured.is_unbound());
    assert!(!captured.same_binding(&original.fresh(None)));
}

#[test]
fn only_an_owned_terminal_on_a_bound_local_installation_can_open_local_paths() {
    let platform = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        os => os,
    };
    let mut machine: desktop_core::navigation::Machine = serde_json::from_value(json!({
        "name":"Work", "id":"server", "machineId":"here", "platform":platform, "version":"1"
    }))
    .unwrap();
    let client = Client::new("http://127.0.0.1:9", None).unwrap();
    let mut local = Session::new(client.clone(), "pane".into(), "/tmp".into());
    local.configure_file_links(&machine);
    assert!(local.file_client().is_none());
    client.bind_local(&machine).unwrap();
    local.configure_file_links(&machine);
    assert!(local.file_client().is_some());
    let mut external = Session::managed(
        client,
        HarnessTerminal::Installation {
            key: "install".into(),
            terminal_id: "other".into(),
        },
    );
    external.configure_file_links(&machine);
    assert!(external.file_client().is_none());
    let mut remote = Session::new(
        Client::new("https://peer.test", None).unwrap(),
        "pane".into(),
        "/tmp".into(),
    );
    remote.configure_file_links(&machine);
    assert!(remote.file_client().is_none());
    machine.machine_id = Some("different".into());
    local.configure_file_links(&machine);
    assert!(local.file_client().is_none());
}
