mod files;
mod local;
mod progress;
mod recovery;

use super::preparation::Step;
use crate::profile::{
    Profile,
    sidebar::{Owner, Route},
};
use crate::shell::readiness;
use desktop_core::Client;
use desktop_onboarding::Preparation;
use files::{Boot, Record};
use std::{env, path::PathBuf};

const INVALID: &str = "Couldn’t verify the server records in this worktree. Check the development server and try again.";
const CHANGED: &str =
    "The server in this worktree changed while connecting. Try again to verify the current server.";

#[derive(Clone)]
pub(in crate::shell) struct Worktree {
    repo: PathBuf,
    local: Option<local::Local>,
    recovering: Option<Box<Owner>>,
}

impl Worktree {
    pub(in crate::shell) fn current(profile: &Profile) -> Option<Self> {
        let repo = PathBuf::from(env::var_os("CODEVISOR_DESKTOP_REPO")?);
        let name = env::var_os("CODEVISOR_DESKTOP_WORKTREE")?;
        let mut tree = Self::new(repo, &name)?;
        let requested = crate::profile::local::requested();
        if requested != (profile.dir == crate::profile::local::root(&tree.repo).join("client")) {
            return None;
        }
        if requested {
            tree.local = Some(local::Local::new(
                tree.repo.clone(),
                profile.directory.clone(),
            ));
        }
        Some(tree)
    }

    pub(in crate::shell) fn is_local(&self) -> bool {
        self.local.is_some()
    }

    pub(in crate::shell) fn label(&self) -> &'static str {
        if self.is_local() {
            "Connect to Local Server"
        } else {
            "Connect to Worktree Server"
        }
    }

    fn new(repo: PathBuf, name: &std::ffi::OsStr) -> Option<Self> {
        (repo.is_absolute()
            && repo.file_name() == Some(name)
            && !repo
                .components()
                .any(|c| c == std::path::Component::ParentDir))
        .then_some(Self {
            repo,
            local: None,
            recovering: None,
        })
    }
}

pub(super) struct Attempt {
    worktree: Worktree,
    child: Option<Boot>,
    boot: Option<Boot>,
    client: Option<Client>,
}

impl Attempt {
    pub(super) fn new(worktree: Worktree) -> Self {
        Self {
            worktree,
            child: None,
            boot: None,
            client: None,
        }
    }

    pub(super) fn retry(&mut self) {
        self.child = None;
        self.boot = None;
        self.client = None;
    }

    async fn read(&mut self) -> Result<Record, &'static str> {
        if let Some(local) = self.worktree.local.clone() {
            let owned = self.child.clone();
            let (boot, record) = tokio::task::spawn_blocking(move || local.read(owned.as_ref()))
                .await
                .map_err(|_| INVALID)??;
            self.child = Some(boot);
            return Ok(record);
        }
        let repo = self.worktree.repo.clone();
        tokio::task::spawn_blocking(move || files::read(&repo))
            .await
            .map_err(|_| INVALID)?
            .map_err(|_| INVALID)
    }

    pub(super) async fn check(&mut self) -> Step {
        let record = match self.read().await {
            Ok(record) => record,
            Err(reason) => return failed(reason),
        };
        let client = match self.resolve(record) {
            Ok(client) => client,
            Err(phase) => return Step::Pending(phase),
        };
        let step = Step::for_client(client.clone(), readiness::probe(&client).await);
        match step {
            Step::Complete(_, ref machine) => {
                if self
                    .worktree
                    .recovering
                    .as_deref()
                    .is_some_and(|owner| owner != &Owner::new(machine, Route::Development))
                {
                    return failed(
                        "The local server identity changed. Choose another server to reconnect explicitly.",
                    );
                }
                if let Ok(Record::Listening(boot, port)) = self.read().await
                    && self.matches(&boot, port)
                {
                    step
                } else {
                    failed(CHANGED)
                }
            }
            Step::Direct => failed(INVALID),
            Step::Pending(_) => step,
        }
    }

    fn matches(&self, boot: &Boot, port: u16) -> bool {
        self.boot.as_ref() == Some(boot)
            && self
                .client
                .as_ref()
                .is_some_and(|client| client.base_url() == format!("http://127.0.0.1:{port}"))
    }

    fn resolve(&mut self, record: Record) -> Result<Client, Preparation> {
        let boot = match &record {
            Record::Missing => {
                return Err(if self.boot.is_some() {
                    Preparation::Failed(CHANGED.into())
                } else if self.child.is_some() {
                    Preparation::Starting {
                        stage: "Starting the local server…",
                        completed: 0,
                        total: 1,
                        work: None,
                    }
                } else {
                    Preparation::WaitingForProcess
                });
            }
            Record::Listening(boot, _) | Record::Progress(boot, _) => boot,
        };
        if self.boot.get_or_insert_with(|| boot.clone()) != boot {
            return Err(Preparation::Failed(CHANGED.into()));
        }
        let port = match record {
            Record::Progress(_, phase) => return Err(phase),
            Record::Listening(_, port) => port,
            Record::Missing => unreachable!(),
        };
        if let Some(client) = &self.client {
            if !self.matches(boot, port) {
                return Err(Preparation::Failed(CHANGED.into()));
            }
            return Ok(client.clone());
        }
        let client = Client::worktree(port, boot.pid, boot.id.clone())
            .map_err(|_| Preparation::Failed(INVALID.into()))?;
        self.client = Some(client.clone());
        Ok(client)
    }
}

fn failed(reason: &str) -> Step {
    Step::Pending(Preparation::Failed(reason.into()))
}

#[cfg(test)]
mod tests;
