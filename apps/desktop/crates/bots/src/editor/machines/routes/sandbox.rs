use super::{CHANGED, Fleet, Identity, Route, check_identity, valid_id};
use crate::editor::BotSandboxGuest;
use anyhow::{Context as _, Result, ensure};
use serde::Deserialize;

#[derive(Deserialize)]
struct GuestIdentity {
    #[serde(flatten)]
    server: Identity,
    #[serde(rename = "cloudDeviceId")]
    device: String,
}

impl GuestIdentity {
    fn check(&self, id: &str, device: &str) -> Result<()> {
        check_identity(id, &self.server.id)?;
        ensure!(
            valid_id(device) && self.device == device,
            "The sandbox device changed."
        );
        Ok(())
    }
}

impl Route {
    pub(in crate::editor) fn require_registered(&self) -> Result<()> {
        ensure!(self.live.home.is_some(), "{CHANGED}");
        self.check()
    }

    pub(in crate::editor) async fn sandbox(
        &self,
        guest: BotSandboxGuest,
        expected: &str,
    ) -> Result<Self> {
        self.require_registered()?;
        let id = &guest.machine_id;
        ensure!(
            self.peer.is_none()
                && guest.sandbox_id == expected
                && guest.client.is_relayed()
                && valid_id(id)
                && !id.to_ascii_lowercase().starts_with("sandbox:")
                && !id.eq_ignore_ascii_case(self.id())
                && !self
                    .live
                    .registrations
                    .contains_key(&guest.client.connection_id()),
            "Couldn’t verify a new sandbox for this bot."
        );
        let instance = self.live.instance(id, &guest.client)?;
        let identity: GuestIdentity = guest.client.get("/v1/info").await?;
        identity.check(id, &guest.device_id)?;
        let mut live = self.live.clone();
        live.home = Some((id.clone(), instance));
        let route = Self::home(guest.client, identity.server, live)?;
        self.check()?;
        route.check_guest()?;
        Ok(route)
    }

    fn check_guest(&self) -> Result<()> {
        self.require_registered()?;
        let guest = &self.home.instance;
        let unique = self.live.current.borrow().values().all(|entry| {
            entry.instance.same_registration(guest) || !entry.instance.duplicates(guest)
        });
        ensure!(self.client().is_relayed() && unique, "{CHANGED}");
        Ok(())
    }

    pub(in crate::editor) async fn verify_guest(&self, device: &str) -> Result<()> {
        self.check_guest()?;
        let identity: GuestIdentity = self.client().get("/v1/info").await?;
        identity.check(self.id(), device)?;
        self.home.instance.check(identity.server.machine_id)?;
        self.check_guest()
    }

    pub(in crate::editor) async fn verify_sandbox_fork(&self, id: &str) -> Result<()> {
        self.fleet().await?.check_sandbox_fork(id)
    }
}

impl Fleet {
    fn check_sandbox_fork(&self, id: &str) -> Result<()> {
        let key = id.to_lowercase();
        let mut matches = self
            .machines
            .iter()
            .filter(|m| m.id.to_lowercase() == key || m.name.to_lowercase() == key);
        let guest = matches
            .next()
            .context("The new sandbox isn’t visible on the source machine.")?;
        ensure!(
            matches.next().is_none()
                && guest.id == id
                && !guest.is_current
                && guest.online
                && guest
                    .ephemeral
                    .as_ref()
                    .and_then(|origin| origin["provider"].as_str())
                    .is_some_and(|provider| !provider.trim().is_empty()),
            "Couldn’t verify the fork destination on the source machine."
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_guest_must_match_both_the_connected_server_and_the_reserved_device() {
        let identity: GuestIdentity = serde_json::from_value(json!({
            "id":"peer","machineId":"instance","cloudDeviceId":"guest","name":"VM"
        }))
        .unwrap();
        assert!(identity.check("peer", "guest").is_ok());
        assert!(identity.check("another", "guest").is_err());
        assert!(identity.check("peer", "another").is_err());
    }

    #[test]
    fn forwarding_requires_a_unique_online_sandbox_even_when_a_name_matches_its_id() {
        let check = |peer_name: &str, online: bool, ephemeral: serde_json::Value| {
            let fleet: Fleet = serde_json::from_value(json!({"machines":[
                {"id":"source","name":peer_name,"isCurrent":true,"online":true},
                {"id":"guest","name":"VM","isCurrent":false,"online":online,"ephemeral":ephemeral}
            ]}))
            .unwrap();
            fleet.check_sandbox_fork("guest")
        };
        let origin = json!({"provider":"tart"});
        assert!(check("Source", true, origin.clone()).is_ok());
        assert!(check("GuEsT", true, origin.clone()).is_err());
        assert!(check("Source", false, origin).is_err());
        assert!(check("Source", true, json!(null)).is_err());
    }
}
