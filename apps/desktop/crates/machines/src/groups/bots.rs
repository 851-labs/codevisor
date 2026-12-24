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
use anyhow::{Result, ensure};
use desktop_core::{Client, ConnectionId, navigation::Machine};
use owner::Owner;
use record::Binding;
use std::{collections::HashMap, sync::Arc};
use tokio::task::JoinSet;

const CHANGED: &str = "The sandbox changed. Check its machine and try again.";

#[derive(Clone, Eq, PartialEq)]
pub struct BotGuest {
    pub server: String,
    pub installation: String,
    pub device: String,
    pub public_key: String,
    pub provider: String,
    pub owner_device: String,
    pub workspaces: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BotSandboxPower {
    Paused,
    Waking,
    Ready,
}

#[derive(Clone)]
pub struct BotSandbox {
    guest: BotGuest,
    owner: Arc<Owner>,
    binding: Binding,
    power: BotSandboxPower,
}

impl BotGuest {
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

impl BotSandbox {
    pub fn guest(&self) -> &BotGuest {
        &self.guest
    }
    pub fn id(&self) -> &str {
        &self.binding.id
    }
    pub fn workspace(&self) -> &str {
        &self.binding.workspace
    }
    pub fn power(&self) -> BotSandboxPower {
        self.power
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
        guests: Vec<BotGuest>,
    ) -> Result<Vec<Self>> {
        if guests.is_empty() || endpoints.is_empty() {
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

    async fn verify(&self) -> Result<BotSandboxPower> {
        let presence = self.owner.cloud.machines().await?;
        ensure!(
            self.guest.registration(&presence).is_some() && self.owner.registered(&presence),
            CHANGED
        );
        self.owner.verify().await?;
        let rows = self.owner.list().await?;
        self.check(&rows)
    }

    pub async fn prepare(self) -> Result<BotResume> {
        let verified = self.verify().await?;
        let current = self.read().await?;
        if current == BotSandboxPower::Paused {
            ensure!(self.can_wake(verified, current), CHANGED);
            self.owner.verify().await?;
        }
        Ok(BotResume {
            target: self,
            current,
        })
    }

    fn can_wake(&self, verified: BotSandboxPower, current: BotSandboxPower) -> bool {
        [self.power, verified, current]
            .into_iter()
            .all(|state| state == BotSandboxPower::Paused)
    }

    async fn read(&self) -> Result<BotSandboxPower> {
        self.owner.verify().await?;
        self.check(&[self.owner.get(self.id()).await?])
    }
}

pub struct BotResume {
    target: BotSandbox,
    current: BotSandboxPower,
}

impl BotResume {
    pub async fn ready(self) -> Result<()> {
        let target = self.target;
        if self.current == BotSandboxPower::Paused {
            let record = target.owner.wake(target.id()).await?;
            target.check(&[record])?;
        }
        if self.current != BotSandboxPower::Ready {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                if target.read().await? == BotSandboxPower::Ready {
                    break;
                }
            }
        }
        ensure!(target.verify().await? == BotSandboxPower::Ready, CHANGED);
        Ok(())
    }
}
