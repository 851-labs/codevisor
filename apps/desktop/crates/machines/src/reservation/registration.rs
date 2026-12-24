use crate::{
    chat::Creator,
    cloud::Presence,
    machine::{Roster, SandboxOrigin},
    sandbox::Sandbox,
};
use anyhow::{Context, Result, ensure};

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Registration {
    Missing,
    Offline,
    Online,
}

impl Creator {
    pub(super) async fn registration(
        &self,
        record: &Sandbox,
        presence: Option<&Presence>,
    ) -> Result<Registration> {
        let device_id = record.guest_id()?;
        ensure!(
            self.composer.info.cloud_device_id.as_deref() != Some(device_id)
                && self.host.info.cloud_device_id.as_deref() != Some(device_id),
            "The sandbox reported a host as its device."
        );
        let owner = if self.profile.runs_in_cloud {
            "codevisor-cloud"
        } else {
            self.host
                .info
                .cloud_device_id
                .as_deref()
                .context("Missing host device.")?
        };
        if let Some(presence) = presence {
            return Registration::in_cloud(record, presence, owner);
        }
        let roster = self.host.client.get::<Roster>("/v1/machines").await?;
        Registration::in_roster(record, &roster, owner)
    }
}

impl Registration {
    pub(super) fn in_cloud(record: &Sandbox, presence: &Presence, owner: &str) -> Result<Self> {
        let Some(device) = presence
            .machines
            .iter()
            .find(|device| Some(&device.device_id) == record.device_id.as_ref())
        else {
            return Ok(Self::Missing);
        };
        ensure!(
            record
                .machine_id
                .as_deref()
                .is_none_or(|id| device.identifies(id)),
            "The sandbox machine doesn’t match its device."
        );
        let runner = record.is_cloud_runner();
        if runner {
            ensure!(
                device
                    .server_id
                    .as_ref()
                    .is_none_or(|id| id == &device.device_id),
                "The runner’s server identity changed."
            );
        }
        let online = device.online && (!runner || device.tunnel.is_some());
        Self::verified(record, device.ephemeral.as_ref(), owner, online)
    }

    pub(super) fn in_roster(record: &Sandbox, roster: &Roster, owner: &str) -> Result<Self> {
        let mut matching = roster
            .machines
            .iter()
            .filter(|machine| Some(&machine.id) == record.machine_id.as_ref());
        let Some(machine) = matching.next() else {
            return Ok(Self::Missing);
        };
        ensure!(
            !machine.is_current && matching.next().is_none(),
            "Ambiguous sandbox machine."
        );
        Self::verified(record, machine.ephemeral.as_ref(), owner, machine.online)
    }

    fn verified(
        record: &Sandbox,
        origin: Option<&SandboxOrigin>,
        owner: &str,
        online: bool,
    ) -> Result<Self> {
        ensure!(
            origin.is_some_and(|origin| origin.provider == record.provider
                && origin.owner_device_id.as_deref() == Some(owner)),
            "This device doesn’t belong to the requested sandbox provider."
        );
        Ok(if online { Self::Online } else { Self::Offline })
    }
}
