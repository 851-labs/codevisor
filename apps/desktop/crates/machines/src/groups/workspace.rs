#[cfg(test)]
mod development;
mod owner;
mod record;
#[cfg(test)]
mod tests;

use super::{Route, distinct, only, routes::CLOUD};
use crate::{
    CloudSession,
    cloud::{Device, Presence},
    sandbox::valid_id,
};
use anyhow::{Context, Result, ensure};
use desktop_core::{Client, ConnectionId, navigation::Machine};
use owner::Owner;
use record::Binding;
use std::{collections::HashMap, sync::Arc};
use tokio::task::JoinSet;

const CHANGED: &str = "The sandbox changed. Check its machine and try again.";

#[derive(Clone, Eq, PartialEq)]
pub struct WorkspaceGuest {
    pub server: String,
    pub installation: String,
    pub device: String,
    pub public_key: String,
    pub provider: String,
    pub owner_device: String,
    pub checkout: Option<String>,
    pub workspaces: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SandboxPower {
    Paused,
    Waking,
    Ready,
}

#[derive(Clone)]
pub struct WorkspaceSandbox {
    guest: WorkspaceGuest,
    owner: Arc<Owner>,
    binding: Binding,
    power: SandboxPower,
    wake_failure: Option<String>,
}

impl WorkspaceGuest {
    fn ids(&self) -> [&str; 3] {
        [&self.device, &self.server, &self.installation]
    }

    fn claims(&self, id: &str) -> bool {
        self.ids().iter().any(|key| key.eq_ignore_ascii_case(id))
            || id
                .strip_prefix("cloud:")
                .is_some_and(|key| key.eq_ignore_ascii_case(&self.device))
    }

    fn registration<'a>(&self, presence: &'a Presence) -> Option<&'a Device> {
        if !self
            .ids()
            .iter()
            .all(|id| valid_id(id) && !id.eq_ignore_ascii_case(CLOUD))
            || !valid_id(&self.owner_device)
            || self.claims(&self.owner_device)
            || !Route::supports(&self.provider, &self.owner_device, false)
            || self.public_key.is_empty()
            || self.workspaces.is_empty()
        {
            return None;
        }
        let row = only(presence.machines.iter().filter(|row| {
            self.claims(&row.device_id)
                || row.server_id.as_deref().is_some_and(|id| self.claims(id))
        }))?;
        let origin = row.ephemeral.as_ref()?;
        (row.device_id == self.device
            && row.public_key.as_ref() == Some(&self.public_key)
            && row
                .server_id
                .as_ref()
                .is_none_or(|id| id == &self.server || id == &format!("cloud:{}", self.device))
            && origin.provider == self.provider
            && origin.owner_device_id.as_ref() == Some(&self.owner_device))
        .then_some(row)
    }
}

impl WorkspaceSandbox {
    pub fn guest(&self) -> &WorkspaceGuest {
        &self.guest
    }
    pub fn id(&self) -> &str {
        &self.binding.id
    }
    pub fn workspace(&self) -> &str {
        &self.binding.workspace
    }
    pub fn power(&self) -> SandboxPower {
        self.power
    }
    pub fn wake_failure(&self) -> Option<&str> {
        self.wake_failure.as_deref()
    }
    pub fn owner_connection(&self) -> Option<ConnectionId> {
        self.owner
            .server
            .as_ref()
            .map(|host| host.client.connection_id())
    }
    pub fn same_session(&self, cloud: &CloudSession) -> bool {
        self.owner.cloud.same_session(cloud)
    }

    pub async fn load(
        cloud: CloudSession,
        endpoints: Vec<(Machine, Client, String)>,
        guests: Vec<WorkspaceGuest>,
    ) -> Result<Vec<Self>> {
        if guests.is_empty()
            || endpoints.is_empty() && guests.iter().all(|guest| guest.owner_device != CLOUD)
        {
            return Ok(Vec::new());
        }
        let presence = cloud.machines().await?;
        let routes: Vec<_> = endpoints
            .into_iter()
            .map(|(machine, client, device)| Route {
                machine,
                client,
                device,
            })
            .collect();
        let mut batches = HashMap::<_, Vec<_>>::new();
        for guest in distinct(guests, |a, b| b.ids().iter().any(|id| a.claims(id))) {
            if guest.registration(&presence).is_some()
                && !routes
                    .iter()
                    .any(|route| guest.ids().iter().any(|id| route.claims(id)))
            {
                batches
                    .entry(guest.owner_device.clone())
                    .or_default()
                    .push(guest);
            }
        }

        let mut reads = JoinSet::new();
        for (device, guests) in batches {
            if let Some(owner) = Owner::new(cloud.clone(), &device, &routes, &presence) {
                reads.spawn(async move { owner.inventory(guests).await });
            }
        }
        let mut offers = Vec::new();
        while let Some(read) = reads.join_next().await {
            if let Ok(Ok(verified)) = read {
                offers.extend(verified);
            }
        }
        Ok(distinct(offers, |a, b| a.id().eq_ignore_ascii_case(b.id())).collect())
    }

    async fn verify(&self) -> Result<Self> {
        let presence = self.owner.cloud.machines().await?;
        ensure!(
            self.guest.registration(&presence).is_some() && self.owner.registered(&presence),
            CHANGED
        );
        self.owner.verify().await?;
        let rows = self.owner.list().await?;
        let verified =
            Self::resolve(self.guest.clone(), self.owner.clone(), &rows).context(CHANGED)?;
        ensure!(self.binding == verified.binding, CHANGED);
        Ok(verified)
    }

    pub async fn prepare(self) -> Result<WorkspaceResume> {
        let verified = self.verify().await?.power;
        let current = self.read().await?;
        if current == SandboxPower::Paused {
            ensure!(self.can_wake(verified, current), CHANGED);
            if self.owner.server.is_none() {
                ensure!(
                    self.owner.cloud.consent(None).await?.agreed,
                    "Enable Sandboxes in Settings."
                );
            }
            self.owner.verify().await?;
        }
        Ok(WorkspaceResume {
            target: self,
            current,
        })
    }

    fn can_wake(&self, verified: SandboxPower, current: SandboxPower) -> bool {
        [self.power, verified, current]
            .into_iter()
            .all(|state| state == SandboxPower::Paused)
    }

    async fn read(&self) -> Result<SandboxPower> {
        self.owner.verify().await?;
        self.check(&[self.owner.get(self.id()).await?])
    }
}

pub enum WorkspaceWake {
    Ready,
    Paused(Box<WorkspaceSandbox>),
}

struct WakeProgress {
    grace_polls: u8,
}

impl WakeProgress {
    fn new(initial: SandboxPower) -> Self {
        Self {
            grace_polls: if initial == SandboxPower::Paused {
                3
            } else {
                0
            },
        }
    }

    fn settled(&mut self, power: SandboxPower) -> bool {
        match power {
            SandboxPower::Ready => true,
            SandboxPower::Waking => {
                self.grace_polls = 0;
                false
            }
            SandboxPower::Paused if self.grace_polls > 0 => {
                self.grace_polls -= 1;
                false
            }
            SandboxPower::Paused => true,
        }
    }
}

pub struct WorkspaceResume {
    target: WorkspaceSandbox,
    current: SandboxPower,
}

impl WorkspaceResume {
    pub async fn ready(self) -> Result<WorkspaceWake> {
        tokio::time::timeout(std::time::Duration::from_secs(180), self.wait_for_guest()).await?
    }

    async fn wait_for_guest(self) -> Result<WorkspaceWake> {
        let target = self.target;
        if self.current == SandboxPower::Paused {
            let record = target.owner.wake(target.id()).await?;
            target.check(&[record])?;
        }
        if self.current != SandboxPower::Ready {
            let mut progress = WakeProgress::new(self.current);
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                if progress.settled(target.read().await?) {
                    break;
                }
            }
        }
        let checked = target.verify().await?;
        match checked.power {
            SandboxPower::Ready => Ok(WorkspaceWake::Ready),
            SandboxPower::Paused => Ok(WorkspaceWake::Paused(Box::new(checked))),
            SandboxPower::Waking => anyhow::bail!(CHANGED),
        }
    }
}
