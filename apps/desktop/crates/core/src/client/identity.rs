use super::{Client, json};
use crate::{
    navigation::Machine,
    sync::{IdentityMismatch, valid_id},
};
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::sync::Arc;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct CloudSandbox {
    device: String,
    id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Identity {
    pub(crate) id: String,
    kind: Kind,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Kind {
    Server {
        instance: String,
        device: Option<String>,
    },
    Runner(CloudSandbox),
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Discovery {
    pub server_id: String,
    pub machine_id: String,
}

impl Discovery {
    fn verify(self, expected: &Identity) -> Result<()> {
        ensure!(
            Identity::installation(&self.server_id, &self.machine_id, None).as_ref()
                == Some(expected),
            IdentityMismatch
        );
        Ok(())
    }
}

impl Identity {
    pub(crate) fn server(expected: &Machine, device: Option<&str>) -> Option<Self> {
        Self::installation(&expected.id, expected.machine_id.as_deref()?, device)
    }

    fn installation(id: &str, instance: &str, device: Option<&str>) -> Option<Self> {
        if !valid_id(id) || !valid_id(instance) || device.is_some_and(|d| !valid_id(d)) {
            return None;
        }
        Some(Self {
            id: id.to_owned(),
            kind: Kind::Server {
                instance: instance.into(),
                device: device.map(str::to_owned),
            },
        })
    }

    fn matches(&self, expected: &Machine) -> bool {
        self.id == expected.id
            && match &self.kind {
                Kind::Server { instance, .. } => expected.machine_id.as_deref() == Some(instance),
                Kind::Runner(_) => expected.machine_id.is_none() && runner_capabilities(expected),
            }
    }

    fn matches_server(
        &self,
        server: &str,
        installation: Option<&str>,
        device: Option<&str>,
    ) -> bool {
        let Kind::Server {
            instance,
            device: expected,
        } = &self.kind
        else {
            return false;
        };
        self.id == server
            && installation == Some(instance)
            && expected.as_deref().is_none_or(|id| device == Some(id))
    }

    pub(crate) fn decode(&self, info: Value) -> Result<Machine> {
        let server = info["id"].as_str().context(IdentityMismatch)?;
        let device = info["cloudDeviceId"].as_str();
        match &self.kind {
            Kind::Server { .. } => ensure!(
                self.matches_server(server, info["machineId"].as_str(), device),
                IdentityMismatch
            ),
            Kind::Runner(sandbox) => ensure!(
                server == self.id
                    && device == Some(&sandbox.device)
                    && self.id == sandbox.device
                    && info.get("machineId").is_none()
                    && info["kind"] == "remote",
                IdentityMismatch
            ),
        }
        let machine: Machine = serde_json::from_value(info).context(IdentityMismatch)?;
        ensure!(self.matches(&machine), IdentityMismatch);
        Ok(machine)
    }

    pub(crate) fn is_runner(&self) -> bool {
        matches!(self.kind, Kind::Runner(_))
    }
}

fn runner_capabilities(machine: &Machine) -> bool {
    machine.platform == "linux"
        && [
            "canonical-chat-v1",
            "session-event-stream-v1",
            "transcript-pagination-v1",
        ]
        .iter()
        .all(|capability| machine.supports(capability))
}

impl Client {
    pub fn bind_cloud_sandbox(&mut self, device: &str, sandbox_id: &str) -> Result<()> {
        let connection = Arc::get_mut(&mut self.0).context("Cannot change a shared connection")?;
        ensure!(
            connection.relayed
                && connection.sandbox.is_none()
                && connection.verified.get().is_none()
                && valid_id(device)
                && valid_id(sandbox_id),
            "Invalid sandbox connection"
        );
        connection.sandbox = Some(CloudSandbox {
            device: device.to_owned(),
            id: sandbox_id.to_owned(),
        });
        Ok(())
    }

    pub async fn identify(&self, expected_device: Option<&str>) -> Result<Machine> {
        self.verify_local_server().await?;
        let info = self.get("/v1/info").await?;
        self.confirm_identity(expected_device, info)
    }

    pub(crate) fn confirm_identity(
        &self,
        expected_device: Option<&str>,
        info: Value,
    ) -> Result<Machine> {
        ensure!(
            self.is_relayed() == expected_device.is_some(),
            IdentityMismatch
        );
        if let Some(device) = expected_device {
            ensure!(
                valid_id(device)
                    && info["cloudDeviceId"].as_str() == Some(device)
                    && self.0.sandbox.as_ref().is_none_or(|s| s.device == device),
                IdentityMismatch
            );
        }
        let identity = if let Some(sandbox) = self
            .0
            .sandbox
            .as_ref()
            .filter(|_| info.get("machineId").is_none())
        {
            Identity {
                id: sandbox.device.clone(),
                kind: Kind::Runner(sandbox.clone()),
            }
        } else {
            Identity::installation(
                info["id"].as_str().unwrap_or_default(),
                info["machineId"].as_str().unwrap_or_default(),
                expected_device,
            )
            .context(IdentityMismatch)?
        };
        let machine = identity.decode(info)?;
        self.bind(identity)?;
        self.record_features(&machine);
        Ok(machine)
    }

    fn bind(&self, identity: Identity) -> Result<()> {
        ensure!(
            *self.0.verified.get_or_init(|| identity.clone()) == identity,
            IdentityMismatch
        );
        Ok(())
    }

    pub fn bind_local(&self, machine: &Machine) -> Result<()> {
        ensure!(!self.is_remote(), IdentityMismatch);
        self.bind(Identity::server(machine, None).context(IdentityMismatch)?)
    }

    pub fn is_local_installation(&self, machine: &Machine) -> bool {
        let platform = match std::env::consts::OS {
            "macos" => "darwin",
            "windows" => "win32",
            os => os,
        };
        machine.platform == platform
            && !self.is_remote()
            && self
                .0
                .verified
                .get()
                .is_some_and(|expected| Identity::server(machine, None).as_ref() == Some(expected))
    }

    fn discovery_request(&self) -> Result<reqwest::RequestBuilder> {
        ensure!(!self.is_relayed(), IdentityMismatch);
        Ok(self.0.http.get(self.0.endpoint.url("/v1/discovery")?))
    }

    pub async fn discover_installation(&self) -> Result<Discovery> {
        json(self.discovery_request()?).await
    }

    pub async fn verified_machine(&self) -> Result<Machine> {
        let proof = self.0.verified.get().context(IdentityMismatch)?;
        self.verify_local_server().await?;
        let machine = proof.decode(self.get("/v1/info").await?)?;
        self.record_features(&machine);
        Ok(machine)
    }

    fn record_features(&self, machine: &Machine) {
        self.0.transcript_details.store(
            machine.supports("transcript-details-v1"),
            std::sync::atomic::Ordering::Relaxed,
        );
    }

    pub fn supports_transcript_details(&self) -> bool {
        !self.is_runner()
            || self
                .0
                .transcript_details
                .load(std::sync::atomic::Ordering::Relaxed)
    }

    pub async fn verify_connection(&self) -> Result<()> {
        if self.is_relayed() {
            self.verified_machine().await?;
        } else {
            let proof = self.0.verified.get().context(IdentityMismatch)?;
            self.verify_local_server().await?;
            self.discover_installation().await?.verify(proof)?;
        }
        Ok(())
    }

    pub(crate) fn identity_for(&self, expected: &Machine) -> Option<Identity> {
        match self.0.verified.get() {
            Some(identity) => identity.matches(expected).then(|| identity.clone()),
            None => Identity::server(expected, None),
        }
    }

    pub fn verified_server_id(&self) -> Option<&str> {
        self.0.verified.get().map(|identity| identity.id.as_str())
    }

    pub fn matches_server(
        &self,
        server: &str,
        installation: Option<&str>,
        device: Option<&str>,
    ) -> bool {
        self.0
            .verified
            .get()
            .is_some_and(|identity| identity.matches_server(server, installation, device))
    }

    pub fn runner_device(&self) -> Option<&str> {
        self.0
            .verified
            .get()
            .filter(|proof| proof.is_runner())
            .map(|proof| proof.id.as_str())
    }

    pub fn runner_sandbox_id(&self) -> Option<&str> {
        match &self.0.verified.get()?.kind {
            Kind::Runner(sandbox) => Some(&sandbox.id),
            Kind::Server { .. } => None,
        }
    }

    pub fn is_runner(&self) -> bool {
        self.runner_device().is_some()
    }

    pub fn machine_scope(&self, machine: &Machine) -> Option<String> {
        match self.identity_for(machine)?.kind {
            Kind::Server { instance, .. } => Some(instance),
            Kind::Runner(sandbox) => Some(format!("runner/{}", sandbox.id)),
        }
    }

    pub async fn verify_runner(&self) -> Result<()> {
        ensure!(self.is_runner(), IdentityMismatch);
        self.verify_connection().await
    }
}

#[cfg(test)]
mod tests;
