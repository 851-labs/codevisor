use super::*;
use std::{collections::BTreeMap, fs, path::Path};

fn launch() -> (tempfile::TempDir, Launch) {
    let temp = tempfile::tempdir().unwrap();
    let repo = desktop_core::profile_path::profile_directory(temp.path()).unwrap();
    let root = repo.join("tmp/desktop/local-server");
    let client = root.join("client");
    fs::create_dir_all(&client).unwrap();
    fs::create_dir_all(repo.join("apps/server/dist")).unwrap();
    fs::write(
        root.join(".codevisor-rust-local"),
        b"codevisor-rust-local-v1\n",
    )
    .unwrap();
    fs::write(repo.join("apps/server/dist/main.js"), []).unwrap();
    let node = repo.join("node");
    fs::write(&node, []).unwrap();
    (
        temp,
        Launch {
            runtime: Runtime::Development(repo),
            profile: Directory::for_draft_test(&client).unwrap(),
            node,
            callback: "codevisor-dev-70d0a8f4d5".into(),
        },
    )
}

#[test]
fn local_server_binds_ephemeral_loopback_and_monitors_this_rust_process() {
    let (_temp, launch) = launch();
    let root = launch.prepare(false).unwrap();
    let command = launch.command(&root, "our-boot").unwrap();
    let command = command.as_std();
    assert_eq!(command.get_program(), launch.node);
    assert_eq!(command.get_current_dir(), Some(root.as_path()));
    let mut args = command.get_args();
    assert_eq!(args.next(), Some(launch.entry().as_os_str()));
    assert_eq!(args.next(), Some("serve".as_ref()));
    let args: Vec<_> = args.map(|arg| arg.to_str().unwrap()).collect();
    let flags: BTreeMap<_, _> = args
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| (pair[0], pair[1]))
        .collect();
    assert_eq!(flags["--host"], "127.0.0.1");
    assert_eq!(flags["--port"], "0");
    assert_eq!(flags["--auth"], "token");
    assert_eq!(flags["--kind"], "local");
    assert_eq!(flags["--direct-path"], "disabled");
    assert_eq!(flags["--boot-id"], "our-boot");
    assert_eq!(flags["--app-owned"], "1");
    assert_eq!(flags["--owner-pid"], std::process::id().to_string());
    assert_eq!(
        Path::new(flags["--db"]),
        root.join("data/rust-local.sqlite")
    );
}

#[test]
fn server_home_state_and_cache_are_siblings_of_the_isolated_desktop() {
    let (_temp, launch) = launch();
    let root = launch.prepare(false).unwrap();
    let command = launch.command(&root, "test").unwrap();
    let vars: BTreeMap<_, _> = command
        .as_std()
        .get_envs()
        .map(|(key, val)| (key.to_str().unwrap(), val.unwrap().to_str().unwrap()))
        .collect();
    for (key, dir) in folders::LOCATIONS {
        let path = Path::new(vars[key]);
        assert_eq!(path, root.join(dir));
        assert!(path.is_dir());
        assert!(!path.starts_with(launch.profile.checked().unwrap()));
    }
    assert_eq!(vars["CODEVISOR_DEV_INSTANCE_ID"], "rust-70d0a8f4d5");
    assert_eq!(vars["CODEVISOR_DEV_URL_SCHEME"], launch.callback);
    assert!(!vars.contains_key("CODEVISOR_DEV_CLOUD_URL"));
    assert!(!vars.contains_key("NODE_OPTIONS"));
}

#[test]
fn retry_rechecks_both_profile_and_server_ownership() {
    let (_temp, launch) = launch();
    let root = launch.prepare(false).unwrap();
    let signature = root.join(".codevisor-rust-local");
    fs::write(&signature, "unrelated").unwrap();
    assert!(launch.prepare(false).is_err());
    fs::write(signature, b"codevisor-rust-local-v1\n").unwrap();
    fs::rename(root.join("client"), root.join("old")).unwrap();
    fs::create_dir(root.join("client")).unwrap();
    assert!(launch.prepare(false).is_err());
}

#[cfg(unix)]
#[test]
fn server_data_and_database_cannot_redirect_into_a_different_profile() {
    use std::os::unix::fs::symlink;
    for path in [
        "data",
        "home",
        "logs",
        "data/rust-local.sqlite",
        "data/rust-local.sqlite-shm",
        "data/server-port.json",
    ] {
        let (_temp, launch) = launch();
        let root = launch.root().unwrap();
        let dest = root.join(path);
        fs::create_dir_all(dest.parent().unwrap()).unwrap();
        symlink(root.join("client"), dest).unwrap();
        assert!(launch.prepare(false).is_err());
    }
}

#[test]
fn retries_cannot_attach_a_new_process_to_an_exited_attempt() {
    let (_temp, launch) = launch();
    let (exit, exited) = watch::channel(false);
    let boot = Boot {
        pid: 11,
        id: "first".into(),
    };
    let local = Local {
        launch: Arc::new(launch),
        running: Arc::new(Mutex::new(Some(Running {
            boot: boot.clone(),
            exited,
        }))),
    };
    assert!(local.watch(11, "first").is_some());
    assert!(local.watch(11, "second").is_none());
    assert!(local.watch(12, "first").is_none());
    assert!(matches!(
        local.read(
            Some(&Boot {
                pid: 12,
                id: "second".into()
            }),
            true
        ),
        Err(EXITED)
    ));
    exit.send_replace(true);
    assert!(matches!(local.read(Some(&boot), true), Err(EXITED)));
}

#[test]
fn scratch_folders_cannot_inherit_the_repository_containing_the_server() {
    let (_temp, launch) = launch();
    let root = launch.prepare(false).unwrap();
    let command = launch.command(&root, "test").unwrap();
    let ceiling = command
        .as_std()
        .get_envs()
        .find(|(key, _)| *key == "GIT_CEILING_DIRECTORIES")
        .and_then(|(_, value)| value)
        .unwrap();
    assert_eq!(env::split_paths(ceiling).collect::<Vec<_>>(), [root]);
}

#[test]
fn database_and_lease_files_cannot_alias_another_profile() {
    for name in [
        "rust-local.sqlite",
        "rust-local.sqlite.server-owner.json",
        "rust-local.sqlite.server-lock",
        "data-upgrade.json",
    ] {
        let (_temp, launch) = launch();
        let root = launch.prepare(false).unwrap();
        let original = root.join("client/original");
        fs::write(&original, "keep").unwrap();
        fs::hard_link(&original, root.join("data").join(name)).unwrap();
        assert!(launch.prepare(false).is_err(), "{name}");
        assert_eq!(fs::read_to_string(&original).unwrap(), "keep");
    }
}

#[cfg(unix)]
#[test]
fn startup_does_not_follow_nested_cleanup_targets() {
    use std::os::unix::fs::symlink;
    for path in [
        "data/attachments",
        "data/attachments/files",
        "data/attachments/objects",
        "data/attachments/objects/sha256",
        "data/attachments/objects/sha256/ab",
        "worktrees/.trash",
        "worktrees/.trash.noindex",
        "worktrees/workspaces.noindex",
        "data/rust-local.sqlite.lock",
        "data/rust-local.sqlite.server-owner.json",
    ] {
        let (_temp, launch) = launch();
        let root = launch.prepare(false).unwrap();
        let link = root.join(path);
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        symlink(root.join("client"), &link).unwrap();
        assert!(launch.prepare(false).is_err(), "{path}");
    }
}

#[test]
fn legitimate_attachment_objects_and_managed_nested_repos_remain_usable() {
    let (_temp, launch) = launch();
    let root = launch.prepare(false).unwrap();
    let shard = root.join("data/attachments/objects/sha256/ab");
    fs::create_dir_all(&shard).unwrap();
    fs::write(shard.join("ab".repeat(32)), "stored").unwrap();
    fs::create_dir_all(root.join("worktrees/workspaces.noindex/sample/.git")).unwrap();
    assert_eq!(launch.prepare(false).unwrap(), root);
}

#[test]
fn only_the_matching_server_lease_hands_shutdown_back_to_the_server() {
    let (_temp, launch) = launch();
    let data = launch.prepare(false).unwrap().join("data");
    let owner = data.join("rust-local.sqlite.server-owner.json");
    let boot = Boot {
        pid: 721,
        id: "current".into(),
    };
    assert!(!owner_monitor(&data, &boot));
    for (pid, id, owned, expected) in [
        (721, "old", true, false),
        (722, "current", true, false),
        (721, "current", false, false),
        (721, "current", true, true),
    ] {
        fs::write(
            &owner,
            serde_json::json!({"pid":pid, "bootId":id, "appOwned":owned}).to_string(),
        )
        .unwrap();
        assert_eq!(owner_monitor(&data, &boot), expected);
    }
    fs::write(owner, "incomplete").unwrap();
    assert!(!owner_monitor(&data, &boot));
}
