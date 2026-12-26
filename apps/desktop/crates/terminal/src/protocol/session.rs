use super::{Frame, Size};
use anyhow::{Result, ensure};
use desktop_core::{Client, HarnessTerminal, ServerError, Socket};
use serde::Deserialize;
use serde_json::json;
use std::{sync::Arc, time::Duration};
use tokio::{sync::Mutex, time::timeout};

mod close;
pub use close::ShellTarget;

#[cfg(test)]
mod development;
#[cfg(test)]
mod tests;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Clone, Copy, PartialEq, Eq)]
enum Owner {
    Pane,
    Installation,
    SignIn,
    DirectSignIn,
}

#[derive(Clone)]
pub(crate) struct Session {
    client: Client,
    key: String,
    cwd: String,
    owner: Owner,
    local_files: bool,
    binding: Arc<Mutex<Option<Created>>>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Created {
    terminal_id: String,
    websocket_path: String,
    pub next_output_seq: u64,
}

#[derive(Debug, Clone)]
pub(crate) struct Changed(pub Option<Created>);

impl std::fmt::Display for Changed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.0.is_some() {
            f.write_str("Another shell replaced this terminal.")
        } else {
            f.write_str("This terminal is no longer running.")
        }
    }
}
impl std::error::Error for Changed {}

impl Created {
    fn for_id(id: String) -> Self {
        Self {
            websocket_path: format!("/v1/terminals/{id}/socket"),
            terminal_id: id,
            next_output_seq: 1,
        }
    }

    fn validate(&self) -> Result<()> {
        let id = &self.terminal_id;
        ensure!(
            !id.is_empty()
                && id.len() <= 256
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                && self.websocket_path == format!("/v1/terminals/{id}/socket")
                && self.next_output_seq > 0,
            "Invalid terminal identity"
        );
        Ok(())
    }

    async fn socket(&self, client: &Client, last: u64) -> Result<Socket> {
        self.validate()?;
        let path = format!("{}?lastOutputSeq={last}&protocol=2", self.websocket_path);
        timeout(CONNECT_TIMEOUT, client.socket(&path)).await?
    }
}

impl Session {
    pub fn new(client: Client, key: String, cwd: String) -> Self {
        Self {
            client,
            key,
            cwd,
            owner: Owner::Pane,
            local_files: false,
            binding: Arc::default(),
        }
    }

    pub fn managed(client: Client, terminal: HarnessTerminal) -> Self {
        let (key, id, owner) = match terminal {
            HarnessTerminal::Installation { key, terminal_id } => {
                (key, terminal_id, Owner::Installation)
            }
            HarnessTerminal::SignIn {
                key: Some(key),
                terminal_id,
            } => (key, terminal_id, Owner::SignIn),
            HarnessTerminal::SignIn {
                key: None,
                terminal_id,
            } => (terminal_id.clone(), terminal_id, Owner::DirectSignIn),
        };
        Self {
            client,
            key,
            cwd: String::new(),
            owner,
            local_files: false,
            binding: Arc::new(Mutex::new(Some(Created::for_id(id)))),
        }
    }

    pub fn fresh(&self, observed: Option<Created>) -> Self {
        Self {
            binding: Arc::new(Mutex::new(observed)),
            ..self.clone()
        }
    }

    pub fn is_unbound(&self) -> bool {
        self.binding.try_lock().is_ok_and(|guard| guard.is_none())
    }

    pub fn same_binding(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.binding, &other.binding)
    }

    pub fn owned(&self) -> bool {
        self.owner == Owner::Pane
    }

    pub fn configure_file_links(&mut self, machine: &desktop_core::navigation::Machine) {
        self.local_files = self.owned() && self.client.is_local_installation(machine);
    }

    pub fn file_client(&self) -> Option<&Client> {
        self.local_files.then_some(&self.client)
    }

    pub fn workspace_path<'a>(&self, file: &'a desktop_core::WorkspaceFile) -> Option<&'a str> {
        self.owned().then(|| file.path_on(&self.client)).flatten()
    }

    pub fn workspace_link(&self, link: &desktop_core::WorkspaceLink) -> Option<String> {
        if !self.owned() {
            return None;
        }
        link.address_on(&self.client)
    }

    pub fn output_only(&self) -> bool {
        self.owner == Owner::Installation
    }

    pub fn has_replay_cursor(&self) -> bool {
        self.owner != Owner::DirectSignIn
    }

    pub fn validate(&self) -> Result<()> {
        validate_key(&self.key, self.output_only())
    }

    fn missing(&self, error: &anyhow::Error) -> bool {
        error.downcast_ref::<ServerError>().is_some_and(|e| {
            matches!(e.status.as_u16(), 404 | 500)
                && e.message == format!("No terminal registered for session: {}", self.key)
        })
    }

    async fn request(&self, size: Size, attach_only: bool) -> Result<Option<Created>> {
        self.validate()?;
        let mut body =
            json!({"sessionId": self.key,"cwd":self.cwd,"cols":size.cols,"rows":size.rows});
        if attach_only || !self.owned() {
            body["attachOnly"] = true.into();
        }
        let result = timeout(
            CONNECT_TIMEOUT,
            self.client.post::<Created>("/v1/terminals", &body),
        )
        .await?;
        match result {
            Ok(created) => {
                created.validate()?;
                Ok(Some(created))
            }
            Err(error) if attach_only && self.missing(&error) => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn accept(&self, expected: Option<&Created>, current: Option<Created>) -> Result<Created> {
        if let Some(old) = expected {
            old.validate()?;
            if current
                .as_ref()
                .is_none_or(|now| now.terminal_id != old.terminal_id)
            {
                return Err(Changed(current).into());
            }
        }
        let mut now = current.ok_or_else(|| anyhow::anyhow!("Couldn’t start this terminal."))?;
        now.validate()?;
        if let Some(old) = expected {
            now.next_output_seq = now.next_output_seq.max(old.next_output_seq);
        }
        Ok(now)
    }

    async fn open(&self, size: Size) -> Result<Created> {
        self.validate()?;
        let mut binding = self.binding.clone().lock_owned().await;
        if let Some(old) = binding.as_ref() {
            old.validate()?;
            if self.owner == Owner::DirectSignIn {
                return Ok(old.clone());
            }
            let current = self.request(size, true).await?;
            let now = self.accept(Some(old), current)?;
            *binding = Some(now.clone());
            return Ok(now);
        }
        ensure!(self.owned(), "Missing managed terminal identity");
        let session = self.clone();
        desktop_core::spawn(async move {
            let now = session.accept(None, session.request(size, false).await?)?;
            *binding = Some(now.clone());
            Ok(now)
        })
        .await?
    }

    pub async fn connect(&self, size: Size, last: u64) -> Result<(Created, Socket)> {
        timeout(CONNECT_TIMEOUT, self.client.verify_connection()).await??;
        let created = self.open(size).await?;
        let socket = created.socket(&self.client, last).await?;
        Ok((created, socket))
    }
}

fn validate_key(key: &str, installation: bool) -> Result<()> {
    ensure!(
        !matches!(key, "" | "." | "..") && key.trim() == key && !key.chars().any(char::is_control),
        "Invalid terminal key"
    );
    ensure!(
        installation || !key.to_ascii_lowercase().starts_with("harness-lifecycle:"),
        "Installer terminals can only be viewed from Settings."
    );
    Ok(())
}

impl ShellTarget {
    pub fn accepts_key(key: &str) -> bool {
        validate_key(key, false).is_ok()
    }
}
