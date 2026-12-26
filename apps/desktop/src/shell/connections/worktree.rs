mod files;
mod local;
mod progress;
mod recovery;
mod selection;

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

const INVALID: &str =
    "Couldn’t verify the local server records. Check Codevisor Server and try again.";
const CHANGED: &str =
    "The local server changed while connecting. Try again to verify the current server.";

#[derive(Clone)]
enum Source {
    Worktree(PathBuf),
    Managed(local::Local),
}

#[derive(Clone)]
pub(in crate::shell) struct Worktree {
    source: Source,
    expected: Option<Box<Owner>>,
    recovering: bool,
}

impl Worktree {
    pub(in crate::shell) fn current(profile: &Profile) -> Option<Self> {
        let requested = crate::profile::local::requested();
        let Some(repo) = env::var_os("CODEVISOR_DESKTOP_REPO").map(PathBuf::from) else {
            if requested || env::var_os("CODEVISOR_DESKTOP_WORKTREE").is_some() {
                return None;
            }
            return Some(Self::from_source(Source::Managed(local::Local::packaged(
                profile.directory.clone(),
            )?)));
        };
        let name = env::var_os("CODEVISOR_DESKTOP_WORKTREE")?;
        let mut tree = Self::new(repo.clone(), &name)?;
        if requested != (profile.dir == crate::profile::local::root(&repo).join("client")) {
            return None;
        }
        if requested {
            tree.source = Source::Managed(local::Local::new(repo, profile.directory.clone()));
        }
        Some(tree)
    }

    fn from_source(source: Source) -> Self {
        Self {
            source,
            expected: None,
            recovering: false,
        }
    }

    fn local(&self) -> Option<&local::Local> {
        match &self.source {
            Source::Worktree(_) => None,
            Source::Managed(local) => Some(local),
        }
    }

    pub(in crate::shell) fn is_local(&self) -> bool {
        self.local().is_some()
    }

    pub(in crate::shell) fn is_packaged(&self) -> bool {
        self.local().is_some_and(local::Local::is_packaged)
    }

    pub(in crate::shell) fn startup(
        &self,
        saved: Option<&Owner>,
        allow_resume: bool,
    ) -> Option<Self> {
        if !self.is_local() {
            return None;
        }
        let mut request = self.clone();
        if self.is_packaged() {
            let owner = saved.filter(|owner| allow_resume && owner.is_packaged())?;
            request.expected = Some(Box::new(owner.clone()));
        }
        Some(request)
    }

    pub(in crate::shell) fn route(client: &Client) -> Route {
        if client.is_packaged_server() {
            Route::Packaged
        } else {
            Route::Development
        }
    }

    pub(in crate::shell) fn label(&self) -> &'static str {
        if self.is_packaged() {
            desktop_onboarding::LOCAL_SERVER
        } else if self.is_local() {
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
        .then(|| Self::from_source(Source::Worktree(repo)))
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
        let repo = match self.worktree.source.clone() {
            Source::Worktree(repo) => repo,
            Source::Managed(local) => {
                let owned = self.child.clone();
                let resume = self.worktree.expected.is_some();
                let (boot, record) =
                    tokio::task::spawn_blocking(move || local.read(owned.as_ref(), resume))
                        .await
                        .map_err(|_| INVALID)??;
                self.child = Some(boot);
                return Ok(record);
            }
        };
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
            Step::Complete(ref verified, ref machine) => {
                if self
                    .worktree
                    .expected
                    .as_deref()
                    .is_some_and(|owner| owner != &Owner::new(machine, Worktree::route(verified)))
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
        let client = match self.worktree.local() {
            Some(local) => local.client(port, boot),
            None => Client::worktree(port, boot.pid, boot.id.clone()),
        }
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
