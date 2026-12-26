use super::INVALID;
use crate::profile::local;
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{
    env, fs,
    os::unix::process::CommandExt,
    path::{Component, Path, PathBuf},
    process::Command,
};

const PREFIX: &str = "com.851labs.Codevisor.Rust.Development.";
const FLAG: &str = "--codevisor-desktop-development";
const MAX_METADATA_BYTES: u64 = 16 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    profile: Option<String>,
    cloud: String,
    #[serde(rename = "localNode")]
    local_node: Option<PathBuf>,
}

pub(super) struct Launch {
    repo: PathBuf,
    worktree: String,
    profile: PathBuf,
    pub(super) scheme: String,
    cloud: String,
    local_node: Option<PathBuf>,
}

impl Launch {
    pub(super) fn load(bundle: &Path, identifier: &str) -> Result<Self> {
        let artifacts = bundle.parent().context(INVALID)?;
        ensure!(artifacts.ends_with("apps/desktop/.artifacts"), INVALID);
        let repo = artifacts.ancestors().nth(3).context(INVALID)?;
        ensure!(
            identifier.starts_with(PREFIX) && !identifier.contains('/'),
            INVALID
        );
        let path = artifacts.join(format!("{identifier}.json"));
        let metadata = path.symlink_metadata().context(INVALID)?;
        ensure!(
            metadata.is_file() && metadata.len() <= MAX_METADATA_BYTES,
            INVALID
        );
        let data = fs::read(path).context(INVALID)?;
        let saved = serde_json::from_slice(&data).ok().context(INVALID)?;
        Self::new(repo, identifier, saved)
    }

    fn new(repo: &Path, identifier: &str, saved: Saved) -> Result<Self> {
        let root = repo.to_str().context(INVALID)?;
        let identity = digest(root)?;
        let default = repo.join("tmp/desktop").join(&identity);
        let mut expected = format!("{PREFIX}{identity}");
        let (profile, callback) = match saved.profile {
            None => (default, digest(&format!("rust:{root}"))?),
            Some(path) => {
                let profile = PathBuf::from(&path);
                ensure!(
                    profile.is_absolute() && profile != default && !path.contains('\0'),
                    INVALID
                );
                ensure!(
                    !profile.components().any(|c| c == Component::ParentDir),
                    INVALID
                );
                let hash = digest(&format!("rust:{root}\0{path}"))?;
                expected.push('.');
                expected.push_str(&hash);
                (profile, hash)
            }
        };
        ensure!(identifier == expected, INVALID);
        if let Some(node) = &saved.local_node {
            ensure!(
                profile == local::root(repo).join("client")
                    && saved.cloud.is_empty()
                    && node.is_absolute()
                    && node.file_name() == Some("node".as_ref())
                    && !node.components().any(|c| c == Component::ParentDir),
                INVALID
            );
        }
        let worktree = repo.file_name().and_then(|s| s.to_str()).context(INVALID)?;
        Ok(Self {
            repo: repo.to_owned(),
            worktree: worktree.to_owned(),
            profile,
            scheme: format!("codevisor-dev-{}", &callback[..10]),
            cloud: local_origin(&saved.cloud).unwrap_or_default().to_owned(),
            local_node: saved.local_node,
        })
    }

    pub(super) fn prepare(&self, executable: &Path) -> Result<()> {
        if env::args_os().nth(1).as_deref() == Some(FLAG.as_ref()) {
            for (name, value) in self.identity() {
                ensure!(env::var_os(name).as_deref() == Some(value), INVALID);
            }
            ensure!(env::var("CODEVISOR_DESKTOP_CLOUD").is_ok(), INVALID);
            ensure!(self.local_node.is_some() == local::requested(), INVALID);
            if let Some(node) = &self.local_node {
                ensure!(
                    env::var_os(local::NODE).as_deref() == Some(node.as_os_str())
                        && env::var("CODEVISOR_DESKTOP_CLOUD").as_deref() == Ok(""),
                    INVALID
                );
            }
            return Ok(());
        }

        Err(self.reopen(executable).exec()).context(INVALID)
    }

    fn identity(&self) -> [(&'static str, &std::ffi::OsStr); 4] {
        [
            ("CODEVISOR_DESKTOP_REPO", self.repo.as_os_str()),
            ("CODEVISOR_DESKTOP_WORKTREE", self.worktree.as_ref()),
            ("CODEVISOR_DESKTOP_DATA", self.profile.as_os_str()),
            ("CODEVISOR_DESKTOP_CALLBACK", self.scheme.as_ref()),
        ]
    }

    fn reopen(&self, executable: &Path) -> Command {
        let mut command = Command::new(executable);
        command
            .arg(FLAG)
            .envs(self.identity())
            .env("CODEVISOR_DESKTOP_CLOUD", &self.cloud);
        if let Some(node) = &self.local_node {
            command.arg(local::FLAG).env(local::NODE, node);
        } else {
            command.env_remove(local::NODE);
        }
        for name in [
            "CODEVISOR_DESKTOP_DEVELOPMENT_CLOUD",
            "CODEVISOR_DESKTOP_DEVELOPMENT_ORIGIN",
            "CODEVISOR_DESKTOP_DEVELOPMENT_BOOT",
            "CODEVISOR_DESKTOP_SERVER",
            "CODEVISOR_DESKTOP_TOKEN",
            "CODEVISOR_NET_CA_FILE",
            "CODEVISOR_NET_CA_PEM",
        ] {
            command.env_remove(name);
        }
        command
    }
}

fn local_origin(value: &str) -> Option<&str> {
    let (host, port) = value.strip_prefix("http://")?.rsplit_once(':')?;
    if !matches!(host, "localhost" | "127.0.0.1" | "[::1]") {
        return None;
    }
    let number = port.parse::<u16>().ok()?;
    (number != 0 && number != 80 && number.to_string() == port).then_some(value)
}

pub(super) fn digest(value: &str) -> Result<String> {
    unsafe extern "C" {
        fn CC_SHA256(data: *const u8, len: u32, result: *mut u8) -> *mut u8;
    }
    let mut bytes = [0; 32];
    let length = value.len().try_into()?;
    let result = unsafe { CC_SHA256(value.as_ptr(), length, bytes.as_mut_ptr()) };
    ensure!(!result.is_null(), INVALID);
    Ok(bytes[..6]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{collections::BTreeMap, ffi::OsStr};

    #[test]
    fn finder_only_restarts_node_for_the_dedicated_local_profile() -> Result<()> {
        let root = tempfile::tempdir()?;
        let repo = root.path();
        let artifacts = repo.join("apps/desktop/.artifacts");
        fs::create_dir_all(&artifacts)?;
        let bundle = artifacts.join("Codevisor Rust (test).app");
        let name = digest(repo.to_str().unwrap())?;
        let load = |suffix: &str, node: &str, cloud: &str| -> Result<Launch> {
            let profile = repo.join(suffix);
            let key = digest(&format!("rust:{}\0{}", repo.display(), profile.display()))?;
            let identifier = format!("{PREFIX}{name}.{key}");
            fs::write(
                artifacts.join(format!("{identifier}.json")),
                serde_json::json!({"profile":profile,"cloud":cloud,"localNode":node}).to_string(),
            )?;
            Launch::load(&bundle, &identifier)
        };
        let local = "tmp/desktop/local-server/client";
        let node = "/opt/homebrew/bin/node";
        assert!(load("other", node, "").is_err());
        assert!(load(local, "/bin/sh", "").is_err());
        assert!(load(local, "relative/node", "").is_err());
        assert!(load(local, "/opt/local/../node", "").is_err());
        assert!(load(local, node, "https://cloud.codevisor.dev").is_err());
        let launch = load(local, node, "")?;
        let command = launch.reopen(Path::new("/binary"));
        assert_eq!(
            command.get_args().collect::<Vec<_>>(),
            [FLAG, "--codevisor-desktop-local-server"]
        );
        let vars: BTreeMap<_, _> = command.get_envs().collect();
        assert_eq!(
            vars[OsStr::new("CODEVISOR_DESKTOP_LOCAL_NODE")],
            Some(OsStr::new(node))
        );
        Ok(())
    }

    #[test]
    fn finder_reopens_the_original_worktree_without_replaying_connection_settings() -> Result<()> {
        let repo = Path::new("/worktrees/alpha");
        let id = digest("/worktrees/alpha")?;
        let saved = Saved {
            profile: None,
            cloud: "http://localhost:4200".into(),
            local_node: None,
        };
        let launch = Launch::new(repo, &format!("{PREFIX}{id}"), saved)?;
        let command = launch.reopen(Path::new("/app"));
        let vars: BTreeMap<_, _> = command.get_envs().collect();
        let value = |name: &str| vars[OsStr::new(name)].and_then(OsStr::to_str);
        assert_eq!(value("CODEVISOR_DESKTOP_REPO"), Some("/worktrees/alpha"));
        assert_eq!(value("CODEVISOR_DESKTOP_WORKTREE"), Some("alpha"));
        let path = repo.join("tmp/desktop").join(id);
        assert_eq!(value("CODEVISOR_DESKTOP_DATA"), path.to_str());
        assert_eq!(
            value("CODEVISOR_DESKTOP_CALLBACK"),
            Some("codevisor-dev-a0b11d4aa5")
        );
        assert_eq!(
            value("CODEVISOR_DESKTOP_CLOUD"),
            Some("http://localhost:4200")
        );
        for name in [
            "CODEVISOR_DESKTOP_TOKEN",
            "CODEVISOR_DESKTOP_SERVER",
            "CODEVISOR_NET_CA_PEM",
        ] {
            assert_eq!(vars[OsStr::new(name)], None);
        }
        Ok(())
    }

    #[test]
    fn moved_missing_or_swapped_profile_metadata_cannot_select_a_different_profile() -> Result<()> {
        let root = tempfile::tempdir()?;
        let repo = root.path();
        let artifacts = repo.join("apps/desktop/.artifacts");
        fs::create_dir_all(&artifacts)?;
        let bundle = artifacts.join("Codevisor Rust (test).app");
        let base = digest(repo.to_str().unwrap())?;
        let key = digest(&format!("rust:{}\0/profiles/one", repo.display()))?;
        let identifier = format!("{PREFIX}{base}.{key}");
        let file = artifacts.join(format!("{identifier}.json"));
        assert!(Launch::load(&bundle, &identifier).is_err());
        for invalid in [
            "{",
            r#"{"profile":null,"cloud":""}"#,
            r#"{"profile":"/profiles/two","cloud":""}"#,
            r#"{"profile":"/profiles/one","cloud":"","server":"unexpected"}"#,
        ] {
            fs::write(&file, invalid)?;
            assert!(Launch::load(&bundle, &identifier).is_err());
        }
        fs::write(
            &file,
            r#"{"profile":"/profiles/one","cloud":"http://[::1]:4300"}"#,
        )?;
        let launch = Launch::load(&bundle, &identifier)?;
        assert_eq!(launch.profile, Path::new("/profiles/one"));
        assert_eq!(launch.scheme, format!("codevisor-dev-{}", &key[..10]));
        assert_eq!(launch.cloud, "http://[::1]:4300");
        assert!(Launch::load(&repo.join("Copy.app"), &identifier).is_err());
        Ok(())
    }

    #[test]
    fn untrusted_cloud_data_explicitly_disables_release_cloud_fallback() -> Result<()> {
        let repo = Path::new("/worktrees/alpha");
        let identifier = format!("{PREFIX}{}", digest(repo.to_str().unwrap())?);
        for cloud in [
            "",
            "https://cloud.codevisor.dev",
            "http://x@localhost:4000",
            "http://localhost:4000/?token=fixture",
            "http://[::1]:0",
            "http://127.0.0.1:65536",
        ] {
            let launch = Launch::new(
                repo,
                &identifier,
                Saved {
                    profile: None,
                    cloud: cloud.into(),
                    local_node: None,
                },
            )?;
            let command = launch.reopen(Path::new("/app"));
            let var = command
                .get_envs()
                .find(|(name, _)| *name == "CODEVISOR_DESKTOP_CLOUD");
            assert_eq!(var.unwrap().1, Some(OsStr::new("")));
        }
        Ok(())
    }
}
