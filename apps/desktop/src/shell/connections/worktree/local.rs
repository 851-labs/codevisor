mod folders;
mod launch;

use super::files::{self, Boot, Record};
use crate::profile::Directory;
use anyhow::{Context, Result, ensure};
use std::{
    env,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tokio::sync::watch;

const INVALID: &str = "Couldn’t verify local server storage or its runtime. Check tmp/desktop/local-server and launch again without --no-build.";
const FAILED: &str =
    "Couldn’t start the local server. Check the development terminal and try again.";
const EXITED: &str = "The local server stopped. Check the development terminal and try again.";

#[derive(Clone)]
pub(super) struct Local {
    launch: Arc<Launch>,
    running: Arc<Mutex<Option<Running>>>,
}

struct Launch {
    repo: PathBuf,
    profile: Directory,
    node: PathBuf,
    callback: String,
}

struct Running {
    boot: Boot,
    exited: watch::Receiver<bool>,
}

impl Local {
    pub(super) fn new(repo: PathBuf, profile: Directory) -> Self {
        Self {
            launch: Arc::new(Launch {
                repo,
                profile,
                node: env::var_os(crate::profile::local::NODE)
                    .unwrap_or_default()
                    .into(),
                callback: env::var("CODEVISOR_DESKTOP_CALLBACK").unwrap_or_default(),
            }),
            running: Default::default(),
        }
    }

    pub(super) fn watch(&self, pid: u32, id: &str) -> Option<watch::Receiver<bool>> {
        let running = self.running.lock().ok()?;
        let process = running.as_ref()?;
        (process.boot.pid == pid && process.boot.id == id).then(|| process.exited.clone())
    }

    pub(super) fn read(&self, expected: Option<&Boot>) -> Result<(Boot, Record), &'static str> {
        let mut running = self.running.lock().map_err(|_| FAILED)?;
        if running.as_ref().is_none_or(Running::stopped) {
            if expected.is_some() {
                return Err(EXITED);
            }
            let root = self.launch.prepare().map_err(|_| INVALID)?;
            *running = Some(self.launch.start(root).map_err(|_| FAILED)?);
        }
        let process = running.as_ref().ok_or(EXITED)?;
        if expected.is_some_and(|boot| boot != &process.boot) {
            return Err(EXITED);
        }
        let root = self.launch.root().map_err(|_| INVALID)?;
        let record = files::read_owned(&root.join("data"), &process.boot).map_err(|_| INVALID)?;
        if process.stopped() {
            return Err(EXITED);
        }
        Ok((process.boot.clone(), record))
    }
}

impl Running {
    fn stopped(&self) -> bool {
        *self.exited.borrow() || self.exited.has_changed().is_err()
    }
}

impl Launch {
    fn start(&self, root: PathBuf) -> Result<Running> {
        let id = uuid::Uuid::new_v4().to_string();
        let mut command = self.command(&root, &id)?;
        ensure!(self.root()? == root);
        let child = command.spawn()?;
        let pid = child.id().context("Missing server process ID.")?;
        let boot = Boot { pid, id };
        let mut server = ServerChild {
            child,
            boot: boot.clone(),
            data: root.join("data"),
        };
        let (exit, exited) = watch::channel(false);
        desktop_core::spawn(async move {
            let _ = server.child.wait().await;
            exit.send_replace(true);
        });
        Ok(Running { boot, exited })
    }
}

struct ServerChild {
    child: tokio::process::Child,
    boot: Boot,
    data: PathBuf,
}

impl Drop for ServerChild {
    fn drop(&mut self) {
        if self.child.id().is_some() && !owner_monitor(&self.data, &self.boot) {
            let _ = self.child.start_kill();
        }
    }
}

fn owner_monitor(data: &std::path::Path, boot: &Boot) -> bool {
    #[derive(serde::Deserialize)]
    struct Lease {
        #[serde(flatten)]
        boot: Boot,
        #[serde(rename = "appOwned")]
        app_owned: bool,
    }
    if !desktop_core::profile_path::profile_directory(data).is_ok_and(|path| path == data) {
        return false;
    }
    let file = data.join(format!("{}.server-owner.json", folders::DATABASE));
    matches!(files::read_file::<Lease>(&file),Ok(Some(lease)) if lease.app_owned && lease.boot == *boot)
}

#[cfg(test)]
mod tests;
