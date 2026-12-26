use super::*;
use crate::shell::connections::worktree::local::{Launch, Runtime};
use serde_json::json;

struct Fixture {
    _temp: tempfile::TempDir,
    profile: PathBuf,
    executable: PathBuf,
    package: Package,
}

fn file(path: &Path, bytes: impl AsRef<[u8]>) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, bytes).unwrap();
}

fn fixture() -> Fixture {
    let temp = tempfile::tempdir().unwrap();
    let root = profile_directory(temp.path()).unwrap();
    let profile = root.join("Clean Alpha");
    fs::create_dir(&profile).unwrap();
    let executable = root.join(if cfg!(target_os = "macos") {
        "Example.app/Contents/MacOS/Codevisor Rust Alpha"
    } else if cfg!(windows) {
        "Alpha/codevisor-desktop.exe"
    } else {
        "Alpha/codevisor-desktop"
    });
    file(&executable, b"fixture");
    let resources = resources(&executable).unwrap();
    assert!(Package::detect(&executable).is_none());
    let identity = json!({"schema":1,"target":target().unwrap(),"version":"dev","buildNumber":5,"sourceRevision":"fixture"});
    file(&resources.join("runtime.json"), identity.to_string());
    let package = Package::detect(&executable).unwrap();
    file(&package.node(), b"Node");
    file(&package.entry(), b"main");
    #[cfg(windows)]
    for (folder, exe) in package.tools().into_iter().zip(["bun.exe", "git.exe"]) {
        file(&folder.join(exe), b"fixture");
    }
    file(&package.dist().join("BUILD.json"), identity.to_string());
    file(&package.dist().join("VERSION"), b"dev\n");
    if !cfg!(windows) {
        file(&package.root().join("TARGET"), target().unwrap());
    }
    Fixture {
        _temp: temp,
        executable,
        profile,
        package,
    }
}

#[test]
fn discovers_the_server_only_beside_the_app_and_creates_private_separate_data_on_demand() {
    let fixture = fixture();
    let package = fixture.package;
    assert!(Package::detect(&fixture.executable.with_file_name("renamed")).is_none());
    assert!(
        Package::detect(
            fixture
                .executable
                .strip_prefix(fixture.profile.parent().unwrap())
                .unwrap()
        )
        .is_none()
    );
    let storage = fixture.profile.with_file_name("Clean Alpha Server");
    package.verify().unwrap();
    assert!(!storage.exists());
    assert!(package.storage(&fixture.profile, false).is_err());
    let node = package.node();
    let entry = package.entry();
    let profile = Directory::for_draft_test(&fixture.profile).unwrap();
    let launch = Launch {
        runtime: Runtime::Packaged(package),
        callback: callback(&profile).unwrap(),
        profile,
        node: node.clone(),
    };
    assert!(launch.prepare(true).is_err());
    assert!(!storage.exists());
    assert_eq!(launch.prepare(false).unwrap(), storage);
    assert!(launch.prepare(true).is_err());
    assert!(!storage.join("data/rust-local.sqlite").exists());
    file(&storage.join("data/rust-local.sqlite"), "");
    assert!(launch.prepare(true).is_err());
    file(&storage.join("data/rust-local.sqlite"), "existing database");
    assert_eq!(launch.prepare(true).unwrap(), storage);
    fs::remove_file(storage.join("data/rust-local.sqlite")).unwrap();
    assert!(launch.prepare(true).is_err());
    let command = launch.command(&storage, "boot").unwrap();
    let cmd = command.as_std();
    assert_eq!(cmd.get_program(), node);
    assert_eq!(cmd.get_args().next(), Some(entry.as_os_str()));
    assert_eq!(cmd.get_current_dir(), Some(storage.as_path()));
    let vars: std::collections::BTreeMap<_, _> = cmd
        .get_envs()
        .map(|(k, v)| (k.to_str().unwrap(), v.unwrap()))
        .collect();
    assert_eq!(vars["CODEVISOR_APP_HOSTED"], "1");
    assert_eq!(vars["HOME"], storage.join("home"));
    for key in [
        "CODEVISOR_DESKTOP_TOKEN",
        "CODEVISOR_DESKTOP_CLOUD",
        "NODE_OPTIONS",
        "CODEVISOR_DEV_CLOUD_URL",
    ] {
        assert!(!vars.contains_key(key));
    }
    let fresh = Package::detect(&fixture.executable).unwrap();
    assert_eq!(fresh.storage(&fixture.profile, false).unwrap(), storage);
    assert_eq!(fresh.storage(&fixture.profile, true).unwrap(), storage);
    assert_ne!(
        fresh
            .storage(&fixture.profile.with_file_name("another"), false)
            .ok(),
        Some(storage)
    );
}

#[test]
fn rejects_wrong_build_damaged_marker_missing_node_or_replaced_package_on_retry() {
    let fixture = fixture();
    let package = &fixture.package;
    package.verify().unwrap();
    let manifest = package.resources.join("runtime.json");
    let original = fs::read(&manifest).unwrap();
    let identity: serde_json::Value = serde_json::from_slice(&original).unwrap();
    for (key, value) in [
        ("target", json!("../external")),
        ("schema", json!(2)),
        ("version", json!("other")),
        ("sourceRevision", json!("other")),
        ("buildNumber", json!(6)),
    ] {
        let mut changed = identity.clone();
        changed[key] = value;
        file(&manifest, changed.to_string());
        assert!(package.verify().is_err());
    }
    file(&manifest, &original);
    fs::remove_file(package.node()).unwrap();
    assert!(package.verify().is_err());
    file(&package.node(), "node");
    let mut replaced = identity;
    replaced["buildNumber"] = json!(6);
    file(&package.dist().join("BUILD.json"), replaced.to_string());
    file(&manifest, replaced.to_string());
    assert!(package.verify().is_err());
}

#[test]
fn never_claims_an_existing_sibling_or_a_substitute_even_with_a_copied_marker() {
    let fixture = fixture();
    let root = fixture.profile.with_file_name("Clean Alpha Server");
    folders::create(&root).unwrap();
    let package = &fixture.package;
    assert!(package.storage(&fixture.profile, true).is_err());
    assert!(!root.join(STORAGE_MARKER).exists());
    fs::remove_dir(&root).unwrap();
    assert_eq!(package.storage(&fixture.profile, true).unwrap(), root);
    fs::rename(&root, fixture.profile.with_file_name("previous")).unwrap();
    folders::create(&root).unwrap();
    file(&root.join(STORAGE_MARKER), SIGNATURE);
    assert!(package.storage(&fixture.profile, true).is_err());
}

#[cfg(unix)]
#[test]
fn fails_closed_on_redirected_resources_or_unprotected_data() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let fixture = fixture();
    let package = &fixture.package;
    let root = package.storage(&fixture.profile, true).unwrap();
    fs::set_permissions(&root, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(package.storage(&fixture.profile, true).is_err());
    let node = package.node();
    let other = fixture.profile.join("node");
    fs::rename(&node, &other).unwrap();
    symlink(&other, &node).unwrap();
    assert!(package.verify().is_err());
    fs::remove_file(&node).unwrap();
    fs::rename(other, &node).unwrap();
    package.verify().unwrap();
    let saved = fixture.profile.join("other");
    fs::rename(package.root(), &saved).unwrap();
    symlink(saved, package.root()).unwrap();
    assert!(package.verify().is_err());
}
