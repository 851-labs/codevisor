mod folders;
mod launch;
mod packaged;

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

enum Runtime {
    Development(PathBuf),
    Packaged(packaged::Package),
}

struct Launch {
    runtime: Runtime,
    profile: Directory,
    node: PathBuf,
    callback: String,
}

struct Running {
    boot: Boot,
    exited: watch::Receiver<bool>,
}

impl Local {
    pub(super) fn packaged(profile: Directory) -> Option<Self> {
        let package = packaged::Package::detect(&env::current_exe().ok()?)?;
        let callback = packaged::callback(&profile).ok()?;
        Some(Self {
            launch: Arc::new(Launch {
                node: package.node(),
                runtime: Runtime::Packaged(package),
                profile,
                callback,
            }),
            running: Default::default(),
        })
    }

    pub(super) fn is_packaged(&self) -> bool {
        matches!(self.launch.runtime, Runtime::Packaged(_))
    }

    pub(super) fn client(&self, port: u16, boot: &Boot) -> Result<desktop_core::Client> {
        match &self.launch.runtime {
            Runtime::Packaged(package) => desktop_core::Client::packaged_server(
                port,
                boot.pid,
                boot.id.clone(),
                package.build()?.clone(),
            ),
            Runtime::Development(_) => {
                desktop_core::Client::worktree(port, boot.pid, boot.id.clone())
            }
        }
    }

    pub(super) fn new(repo: PathBuf, profile: Directory) -> Self {
        Self {
            launch: Arc::new(Launch {
                runtime: Runtime::Development(repo),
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

    pub(super) fn read(
        &self,
        expected: Option<&Boot>,
        resume: bool,
    ) -> Result<(Boot, Record), &'static str> {
        let (invalid, failed, exited) = if self.is_packaged() {
            (
                "Couldn’t verify the bundled Codevisor Server or its data folder. Check the installation and folder permissions, then try again.",
                "Couldn’t start the bundled Codevisor Server. Check the installation and try again.",
                "The bundled Codevisor Server stopped. Check that the server data is available and try again.",
            )
        } else {
            (INVALID, FAILED, EXITED)
        };
        let mut running = self.running.lock().map_err(|_| failed)?;
        if running.as_ref().is_none_or(Running::stopped) {
            if expected.is_some() {
                return Err(exited);
            }
            let root = self.launch.prepare(resume).map_err(|_| invalid)?;
            *running = Some(self.launch.start(root).map_err(|_| failed)?);
        }
        let process = running.as_ref().ok_or(exited)?;
        if expected.is_some_and(|boot| boot != &process.boot) {
            return Err(exited);
        }
        let root = self.launch.root().map_err(|_| invalid)?;
        let record = files::read_owned(&root.join("data"), &process.boot).map_err(|_| invalid)?;
        if process.stopped() {
            return Err(exited);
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
