pub(super) mod git;
mod health;

use desktop_core::{Client, ServerError, navigation::Machine};
use health::Health;
pub(super) use health::Migration;
use serde::Deserialize;
use std::{io, time::Duration};
use tokio::time::{error::Elapsed, timeout};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(3);

pub(super) fn local_installation(client: &Client, machine: &Machine) -> bool {
    let platform = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        os => os,
    };
    machine.platform == platform
        && !client.is_remote()
        && client.verified_server_id().is_some()
        && client.bind_local(machine).is_ok()
}

#[derive(Clone, Debug)]
pub(super) enum Status {
    Direct,
    Waiting(String),
    Migrating(Migration),
    MissingGit,
    Failed(String),
    Ready(Machine),
}

pub(super) async fn probe(client: &Client) -> Status {
    match request(client.verify_development_server()).await {
        Ok(false) => return Status::Direct,
        Err(error) => return Check::Boot.failure(error),
        Ok(true) => {}
    }

    let Some(boot) = Boot::current(client) else {
        return changed_server();
    };
    let status = boot
        .inspect(
            client.get("/v1/health"),
            client.get("/v1/info"),
            client.verify_development_server(),
        )
        .await;
    if let Status::Ready(machine) = &status
        && client.bind_local(machine).is_err()
    {
        return changed_server();
    }
    status
}

struct Boot {
    boot_id: String,
    pid: u32,
}

impl Boot {
    fn current(client: &Client) -> Option<Self> {
        let (pid, boot_id) = client.development_boot()?;
        Some(Self {
            pid,
            boot_id: boot_id.to_owned(),
        })
    }

    async fn inspect(
        &self,
        health: impl Future<Output = anyhow::Result<Health>>,
        info: impl Future<Output = anyhow::Result<Info>>,
        confirm: impl Future<Output = anyhow::Result<bool>>,
    ) -> Status {
        let health = match request(health).await {
            Ok(health) => health,
            Err(error) => return Check::Health.failure(error),
        };
        if health.boot_id != self.boot_id || health.process_id != self.pid {
            return changed_server();
        }
        if let Some(status) = health.pending() {
            return status;
        }

        let info = match request(info).await {
            Ok(info) => info,
            Err(error) => return Check::Machine.failure(error),
        };
        if !info.matches(&health) {
            return changed_server();
        }
        if !info.identifies_machine() {
            return Status::Failed(
                "Codevisor Server returned an invalid machine identity. Check the development server and retry.".into(),
            );
        }
        match request(confirm).await {
            Ok(true) if health.git.as_deref() == Some("missing") => Status::MissingGit,
            Ok(true) => Status::Ready(info.machine),
            Ok(false) => changed_server(),
            Err(error) => Check::Boot.failure(error),
        }
    }
}

#[derive(Deserialize)]
struct Info {
    kind: String,
    #[serde(flatten)]
    machine: Machine,
}

impl Info {
    fn matches(&self, health: &Health) -> bool {
        self.kind == "local"
            && !self.machine.version.trim().is_empty()
            && self.machine.version == health.version
    }

    fn identifies_machine(&self) -> bool {
        valid_id(&self.machine.id) && self.machine.machine_id.as_deref().is_some_and(valid_id)
    }
}

fn valid_id(id: &str) -> bool {
    !matches!(id, "" | "." | "..")
        && id.trim() == id
        && !id.contains(char::is_control)
        && !id.contains(['|', '/', '\\'])
        && !id.to_ascii_lowercase().starts_with("cloud:")
}

fn changed_server() -> Status {
    Status::Failed(
        "Couldn’t verify this worktree’s server. If you restarted it, choose Change Server and connect to this worktree again.".into(),
    )
}

async fn request<T>(work: impl Future<Output = anyhow::Result<T>>) -> anyhow::Result<T> {
    timeout(REQUEST_TIMEOUT, work).await?
}

pub(super) fn transient_read(error: &anyhow::Error) -> bool {
    if desktop_core::sync::is_identity_mismatch(error) {
        return false;
    }
    if let Some(server) = error.downcast_ref::<ServerError>() {
        return matches!(server.status.as_u16(), 408 | 429 | 500..=599);
    }
    if error.is::<io::Error>() || error.is::<Elapsed>() {
        return true;
    }
    error.source().is_some()
        && !error.is::<serde_json::Error>()
        && !error.is::<&'static str>()
        && !error.is::<String>()
}

enum Check {
    Boot,
    Health,
    Machine,
}

impl Check {
    fn failure(self, error: anyhow::Error) -> Status {
        let subject = match self {
            Self::Boot => "the development server’s identity",
            Self::Health => "server health",
            Self::Machine => "machine information",
        };
        if let Some(response) = error.downcast_ref::<ServerError>() {
            return http_failure(subject, response.status.as_u16());
        }
        if error.is::<Elapsed>() {
            return Status::Waiting(format!(
                "Timed out checking {subject}. Check that the development server is running."
            ));
        }
        if error.is::<serde_json::Error>() {
            return Status::Failed(format!(
                "Couldn’t read {subject}. Check that the server and desktop client are up to date."
            ));
        }
        if let Some(cause) = error
            .chain()
            .find_map(|source| source.downcast_ref::<io::Error>())
        {
            if cause.kind() == io::ErrorKind::ConnectionRefused {
                return Status::Waiting(
                    "The connection was refused. Check that this worktree’s development server is running.".into(),
                );
            }
            return Status::Waiting(format!(
                "Lost the connection while checking {subject}. Check that the development server is running."
            ));
        }
        match self {
            Self::Boot => changed_server(),
            _ => Status::Waiting(format!(
                "Couldn’t read {subject}. Check the development server and retry."
            )),
        }
    }
}

fn http_failure(subject: &str, code: u16) -> Status {
    let message = format!("Couldn’t check {subject} (HTTP {code}).");
    match code {
        408 | 429 | 502..=504 => Status::Waiting(format!(
            "{message} Waiting for Codevisor Server to respond."
        )),
        401 | 403 => Status::Failed(format!(
            "{message} Check access to this server and reconnect."
        )),
        _ => Status::Failed(format!(
            "{message} Check the development server log and retry."
        )),
    }
}

#[cfg(test)]
mod tests;
