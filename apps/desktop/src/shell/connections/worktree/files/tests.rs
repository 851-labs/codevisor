use super::*;
use serde_json::json;
use std::fs;

fn status(pid: u32, boot: &str) -> Progress {
    serde_json::from_value(json!({
        "pid":pid, "bootId":boot, "state":"starting", "version":1, "stage":"loadingRuntime",
        "startedAt":"2025-01-01T00:00:00Z", "updatedAt":"2025-01-01T00:00:01Z",
        "completed":2, "total":7
    }))
    .unwrap()
}

fn port() -> Port {
    Port {
        boot: Boot {
            pid: 10,
            id: "old".into(),
        },
        port: 9933,
    }
}

#[test]
fn a_dead_process_cannot_supply_an_address_or_conflict_with_a_live_listener() {
    assert!(matches!(
        resolve(Some(port()), None, |_| Ok(false)).unwrap(),
        Record::Missing
    ));
    assert!(matches!(
        resolve(Some(port()), Some(status(11, "next")), |b| Ok(b.pid == 10)).unwrap(),
        Record::Listening(_, 9933)
    ));
    assert!(resolve(Some(port()), Some(status(11, "next")), |_| Ok(true)).is_err());
    assert!(resolve(Some(port()), Some(status(10, "recycled")), |_| Ok(true)).is_err());
}

#[test]
fn reads_an_atomic_port_record_only_for_a_live_process() {
    let temp = tempfile::tempdir().unwrap();
    assert!(matches!(read(temp.path()).unwrap(), Record::Missing));
    let root = temp.path().join("tmp/.codevisor/data");
    fs::create_dir_all(&root).unwrap();
    let path = root.join("server-port.json");
    let valid = json!({"port": 9933, "pid": std::process::id(), "bootId":"test"});
    fs::write(&path, valid.to_string()).unwrap();
    assert!(
        matches!(read(temp.path()).unwrap(), Record::Listening(boot, 9933) if boot.id == "test")
    );
    for value in [
        json!({"port": 9933, "pid": 0, "bootId":"test"}),
        json!({"port": 0, "pid": std::process::id(), "bootId":"test"}),
        json!({"port": 65536, "pid": 100, "bootId":"test"}),
        json!({"port": 9933, "pid": 100, "bootId":" "}),
    ] {
        fs::write(&path, value.to_string()).unwrap();
        assert!(read(temp.path()).is_err());
    }
    fs::write(path, format!("{valid}{}", " ".repeat(LIMIT as usize))).unwrap();
    assert!(read(temp.path()).is_err());
}

#[cfg(unix)]
#[test]
fn redirected_data_and_port_files_are_ignored() {
    let temp = tempfile::tempdir().unwrap();
    let unrelated = tempfile::tempdir().unwrap();
    let root = temp.path().join("tmp/.codevisor/data");
    fs::create_dir_all(root.parent().unwrap()).unwrap();
    let path = unrelated.path().join("server-port.json");
    fs::write(
        &path,
        json!({"port":9933,"pid":std::process::id(),"bootId":"test"}).to_string(),
    )
    .unwrap();
    std::os::unix::fs::symlink(unrelated.path(), &root).unwrap();
    assert!(read(temp.path()).is_err());
    fs::remove_file(&root).unwrap();
    fs::create_dir_all(&root).unwrap();
    std::os::unix::fs::symlink(&path, root.join("server-port.json")).unwrap();
    assert!(read(temp.path()).is_err());
}

#[test]
fn owned_startup_only_accepts_records_for_the_child_and_its_current_boot() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path();
    let child = Boot {
        pid: std::process::id(),
        id: "mine".into(),
    };
    let write = |pid, id| {
        fs::write(
            data.join("server-port.json"),
            json!({"pid":pid,"bootId":id,"port":4811}).to_string(),
        )
        .unwrap()
    };
    write(child.pid, "stale");
    assert!(matches!(read_owned(data, &child).unwrap(), Record::Missing));
    write(child.pid + 1, "mine");
    assert!(matches!(read_owned(data, &child).unwrap(), Record::Missing));
    write(child.pid, "mine");
    assert!(
        matches!(read_owned(data, &child).unwrap(), Record::Listening(boot, 4811) if boot == child)
    );
}
