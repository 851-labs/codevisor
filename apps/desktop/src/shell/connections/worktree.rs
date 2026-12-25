mod files;
mod progress;

use super::preparation::Step;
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
}

impl Worktree {
    pub(in crate::shell) fn current() -> Option<Self> {
        let repo = PathBuf::from(env::var_os("CODEVISOR_DESKTOP_REPO")?);
        let name = env::var_os("CODEVISOR_DESKTOP_WORKTREE")?;
        Self::new(repo, &name)
    }

    fn new(repo: PathBuf, name: &std::ffi::OsStr) -> Option<Self> {
        (repo.is_absolute()
            && repo.file_name() == Some(name)
            && !repo
                .components()
                .any(|c| c == std::path::Component::ParentDir))
        .then_some(Self { repo })
    }

    async fn read(&self) -> anyhow::Result<Record> {
        let repo = self.repo.clone();
        tokio::task::spawn_blocking(move || files::read(&repo)).await?
    }
}

pub(super) struct Attempt {
    worktree: Worktree,
    boot: Option<Boot>,
    client: Option<Client>,
}

impl Attempt {
    pub(super) fn new(worktree: Worktree) -> Self {
        Self {
            worktree,
            boot: None,
            client: None,
        }
    }

    pub(super) fn retry(&mut self) {
        self.boot = None;
        self.client = None;
    }

    pub(super) async fn check(&mut self) -> Step {
        let record = match self.worktree.read().await {
            Ok(record) => record,
            Err(_) => return failed(INVALID),
        };
        let client = match self.resolve(record) {
            Ok(client) => client,
            Err(phase) => return Step::Pending(phase),
        };
        let step = Step::for_client(client.clone(), readiness::probe(&client).await);
        match step {
            Step::Complete(_, _) => {
                if let Ok(Record::Listening(boot, port)) = self.worktree.read().await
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
