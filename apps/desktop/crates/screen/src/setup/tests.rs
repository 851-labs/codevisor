use super::*;
use serde_json::{Value, json};

fn status(data: Value) -> Status {
    serde_json::from_value::<Desktop>(data).unwrap().status()
}

#[test]
fn only_remote_linux_checks_setup_and_never_instead_of_a_shared_screen_or_host_decision() {
    let mut info: Info =
        serde_json::from_value(json!({"platform":"linux","name":"Host","kind":"local"})).unwrap();
    assert!(!supported(&info, true));
    info.features.push("desktop-setup-v1".into());
    assert!(supported(&info, true));
    assert!(!supported(&info, false));
    assert!(!advertises_sharing(&info));
    info.features.push("screen-sharing-v1".into());
    assert!(advertises_sharing(&info));
    info.platform = "darwin".into();
    assert!(!supported(&info, true));

    let mut reply = json!({"version":1,"provider":"vnc","status":"failed","displays":[]});
    let needs_check = |reply: &Value| unavailable(&serde_json::from_value(reply.clone()).unwrap());
    assert!(needs_check(&reply));
    reply["status"] = json!("busy");
    assert!(!needs_check(&reply));
    reply["status"] = json!("stopped");
    reply["reason"] = json!("stopped-on-host");
    assert!(!needs_check(&reply));
    reply["status"] = json!("available");
    reply["reason"] = Value::Null;
    reply["displays"] = json!([{"id":"vnc:screen","name":"Screen","width":0,"height":0}]);
    assert!(!needs_check(&reply));
}

#[test]
fn setup_status_does_not_offer_a_command_during_install_or_for_replacements() {
    let mut desktop = json!({
        "state":"none","missing":["Xvnc"],"packageManager":"apt","sudo":"passwordless",
        "failure":"install output\ntrace"
    });
    assert_eq!(
        status(desktop.clone()).offer(),
        Some(("Set Up a Desktop", None))
    );
    desktop["state"] = json!("outdated");
    assert_eq!(
        status(desktop.clone()).offer(),
        Some(("Set Up Again", None))
    );
    desktop["sudo"] = json!("password");
    desktop["oldDesktop"] = json!({"units":["legacy.service"]});
    assert_eq!(
        status(desktop.clone()).offer(),
        Some(("Set Up Again", None))
    );
    desktop["unitOwnedByAnother"] = json!(true);
    assert!(status(desktop.clone()).offer().is_none());
    desktop["busy"] = json!("installer output");
    assert_eq!(status(desktop), Status::Installing);
    assert_eq!(
        status(json!({"state":"running","missing":[]})),
        Status::Starting
    );
    assert!(Status::Starting.offer().is_none());
    assert!(Status::NotShared.offer().is_none());
    assert_eq!(
        status(json!({"state":"stopped","missing":[],"problem":"raw\ntrace"})).message("Host"),
        "The desktop on Host isn't running."
    );
}

#[test]
fn administrator_handoff_uses_only_the_server_setup_command_shape() {
    let command = "/opt/codevisor/bin/node /opt/codevisor/cli.js desktop setup";
    let custom = format!("env CODEVISOR_DATA_DIR=/srv/codevisor/data {command}");
    let quoted = "env 'CODEVISOR_DATA_DIR=/srv/data dir' '/opt/app dir/node' '/opt/app dir/cli.js' desktop setup";
    for (suggested, expected) in [
        (command, command),
        (custom.as_str(), custom.as_str()),
        (quoted, quoted),
        ("", DEFAULT_COMMAND),
        (
            "/bin/sh /opt/codevisor/cli.js desktop setup",
            DEFAULT_COMMAND,
        ),
        ("/bin/node /opt/$HOME/cli.js desktop setup", DEFAULT_COMMAND),
        (
            "/bin/node '/opt/../../cli.js' desktop setup",
            DEFAULT_COMMAND,
        ),
        (
            "env 'CODEVISOR_DATA_DIR=/srv/$data' /bin/node /opt/cli.js desktop setup",
            DEFAULT_COMMAND,
        ),
        (
            "'/bin/node' '/opt/app dir/cli.js desktop setup",
            DEFAULT_COMMAND,
        ),
        (
            "/bin/node /opt/app dir/cli.js desktop setup",
            DEFAULT_COMMAND,
        ),
        ("/bin/node /opt/cli.js desktop setup\r", DEFAULT_COMMAND),
        ("/bin/node /opt/cli.js desktop setup --yes", DEFAULT_COMMAND),
        (
            "/bin/node /opt/cli.js desktop setup; echo unexpected",
            DEFAULT_COMMAND,
        ),
    ] {
        let setup = status(
            json!({"state":"none","missing":["Xvnc"],"packageManager":"apt","sudo":"password","setupCommand":suggested}),
        );
        assert_eq!(setup.offer(), Some(("Open Terminal", Some(expected))));
        assert_eq!(
            setup.message("Host"),
            "Installing packages needs an administrator on Host."
        );
    }
}

#[test]
fn setup_errors_never_show_server_output_or_offer_setup_on_a_failed_check() {
    for (code, message) in [
        (404, "Desktop setup isn’t available on Host."),
        (500, "Couldn't check the desktop on Host."),
        (403, "Couldn't check the desktop on Host."),
    ] {
        let error = ServerError {
            status: reqwest::StatusCode::from_u16(code).unwrap(),
            message: "failed\ntrace".into(),
        };
        let result = Status::failed(&error.into());
        assert_eq!(result.message("Host"), message);
        assert_eq!(result.offer(), None);
    }
}
