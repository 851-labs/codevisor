use super::*;
use crate::profile::sidebar::Route;
use serde_json::{Value, json};

fn local() -> Value {
    json!({"id":"host", "name":"Studio", "os":"darwin", "online":true, "isCurrent":true})
}

fn offline() -> Value {
    json!({"id":"cloud:old", "name":"Studio", "online":false, "isCurrent":false})
}

fn sandbox() -> Value {
    json!({"id":"guest", "name":"Guest", "online":true, "isCurrent":false,
        "ephemeral":{"provider":"tart","ownerDeviceId":"owner"}})
}

fn count(machines: Value) -> Option<usize> {
    let bytes = serde_json::to_vec(&json!({"machines":machines})).unwrap();
    reply::persistent_count(&bytes, "host")
}

#[test]
fn counts_persistent_ids_even_when_offline_or_named_like_the_local_machine() {
    assert_eq!(count(json!([local()])), Some(1));
    assert_eq!(count(json!([local(), sandbox()])), Some(1));
    let peer = json!({"id":"linux", "name":"Studio", "online":true, "isCurrent":false});
    assert_eq!(count(json!([offline(), local(), sandbox()])), Some(2));
    assert_eq!(count(json!([peer, offline(), local(), sandbox()])), Some(3));
}

#[test]
fn requires_one_online_persistent_current_row_with_the_exact_server_id() {
    assert_eq!(count(json!([])), None);
    assert_eq!(count(json!([offline()])), None);
    for (key, value) in [
        ("id", json!("HOST")),
        ("id", json!("installation")),
        ("isCurrent", json!(false)),
        ("online", json!(false)),
        ("ephemeral", sandbox()["ephemeral"].clone()),
    ] {
        let mut current = local();
        current[key] = value;
        assert_eq!(count(json!([current, offline()])), None, "{key}");
    }

    let mut second = local();
    second["id"] = json!("second");
    assert_eq!(count(json!([local(), second])), None);
}

#[test]
fn any_duplicate_or_invalid_id_disqualifies_the_entire_roster() {
    for id in [
        "host",
        "HOST",
        "cloud:old",
        "cloud:OLD",
        "",
        " ",
        "cloud:",
        "cloud: x",
        "remote ",
        "bad\nid",
        "a/b",
        r"a\b",
        "a|b",
        ".",
        "..",
    ] {
        let mut guest = sandbox();
        guest["id"] = json!(id);
        assert_eq!(count(json!([local(), offline(), guest])), None, "{id:?}");
    }
}

#[test]
fn malformed_rows_never_turn_into_persistent_peers() {
    for invalid in [
        b"".as_slice(),
        b"null",
        b"{}",
        br#"{"machines":null}"#,
        b"{",
    ] {
        assert_eq!(reply::persistent_count(invalid, "host"), None);
    }
    for field in ["id", "online", "name", "isCurrent"] {
        let mut row = offline();
        row.as_object_mut().unwrap().remove(field);
        assert_eq!(count(json!([local(), row])), None, "{field}");
    }
    for value in [
        Value::Null,
        json!(false),
        json!({}),
        json!({"provider":"tart"}),
    ] {
        let mut row = offline();
        row["ephemeral"] = value;
        assert_eq!(count(json!([local(), row])), None);
    }
}

fn machine() -> Machine {
    let platform = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        os => os,
    };
    serde_json::from_value(json!({
        "id":"host", "machineId":"installation", "name":"Studio", "version":"1", "platform":platform
    }))
    .unwrap()
}

#[test]
fn only_the_bound_local_installation_can_supply_a_roster() {
    let machine = machine();
    let owner = Owner::new(&machine, Route::Development);
    let other = Machine {
        machine_id: Some("other".into()),
        ..machine.clone()
    };
    for client in [
        Client::worktree(1375, 27, "boot".into()).unwrap(),
        Client::read_only_worktree(1375, 27, "boot".into()).unwrap(),
    ] {
        assert!(!verified_local(&client, &machine, &owner));
        client.bind_local(&machine).unwrap();
        assert!(verified_local(&client, &machine, &owner));
        assert!(!verified_local(
            &client,
            &other,
            &Owner::new(&other, Route::Development)
        ));
        assert!(!verified_local(
            &client,
            &machine,
            &Owner::new(&other, Route::Development)
        ));
        let direct = Owner::new(&machine, Route::Direct(client.base_url().into()));
        assert!(!verified_local(&client, &machine, &direct));
    }
    let relay = Client::remote("http://127.0.0.1:1375", "relay".into()).unwrap();
    assert!(!verified_local(&relay, &machine, &owner));
}
