use crate::{
    MachinesPane,
    api::{Api, Data, path_id},
    cloud::Presence,
    machine::{Roster, ServerInfo},
    operation::Operation,
};
use anyhow::{Result, ensure};
use gpui::Context;

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Removal {
    pub machine_id: String,
    pub name: String,
    pub device_id: Option<String>,
}

impl MachinesPane {
    pub(super) fn removal(&self, id: &str) -> Option<Removal> {
        if self.api.server.is_remote() && self.api.cloud.is_some() && self.remote.is_none() {
            return None;
        }
        let local_id = self
            .remote
            .as_ref()
            .and_then(|access| access.local_device_id.as_deref());
        let removal = self.data.removal(id, local_id)?;
        if self.api.cloud.is_some() && removal.device_id.is_none() {
            return None;
        }
        Some(removal)
    }

    pub(super) fn disconnect(&mut self, id: &str, cx: &mut Context<Self>) {
        if let Some(target) = self.removal(id) {
            self.request(Operation::Disconnect(target), cx);
        }
    }
}

impl Data {
    pub fn removal(&self, id: &str, local_device: Option<&str>) -> Option<Removal> {
        let machine = self.machine(id).filter(|m| m.can_disconnect())?;
        let device = self.device(machine);
        if self.info.as_ref().is_some_and(|info| info.id == id)
            || local_device.is_some_and(|local| id.strip_prefix("cloud:") == Some(local))
            || device.is_some_and(|d| {
                d.ephemeral.is_some() || Some(d.device_id.as_str()) == local_device
            })
        {
            return None;
        }
        Some(Removal {
            machine_id: machine.id.clone(),
            name: machine.name.clone(),
            device_id: device.map(|d| d.device_id.clone()),
        })
    }
}

impl Removal {
    pub async fn run(&self, api: &Api) -> Result<()> {
        if let Some(id) = &self.device_id {
            let (info, presence) = api.cloud_identity().await?;
            ensure!(self.matches_peer(&info, &presence), "This machine changed.");
            return api.session()?.remove(id).await;
        }
        let roster: Roster = api.server.get("/v1/machines").await?;
        ensure!(self.matches_roster(&roster), "This machine changed.");
        let path = format!("/v1/machines/{}", path_id(&self.machine_id)?);
        let after: Roster = api.server.delete(&path).await?;
        ensure!(
            !after.machines.iter().any(|m| m.id == self.machine_id),
            "Machine is still listed."
        );
        Ok(())
    }

    fn matches_roster(&self, roster: &Roster) -> bool {
        let mut targets = roster.machines.iter().filter(|m| m.id == self.machine_id);
        targets
            .next()
            .is_some_and(|m| m.can_disconnect() && m.name == self.name)
            && targets.next().is_none()
    }

    fn matches_peer(&self, info: &ServerInfo, presence: &Presence) -> bool {
        presence.matches(info)
            && self.machine_id != info.id
            && self.device_id != info.cloud_device_id
            && presence.machines.iter().any(|d| {
                Some(&d.device_id) == self.device_id.as_ref()
                    && d.identifies(&self.machine_id)
                    && d.name == self.name
                    && d.ephemeral.is_none()
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn listed() -> Data {
        let info: ServerInfo = serde_json::from_value(json!({
            "id":"host","name":"Host","cloudDeviceId":"a","version":"1","platform":"linux"
        }))
        .unwrap();
        let presence: Presence = serde_json::from_value(json!({"machines":[
            {"deviceId":"a","serverId":"host","online":true,"name":"Host"},
            {"deviceId":"b","serverId":"peer","online":false,"name":"Workstation"},
            {"deviceId":"c","online":false,"name":"Offline"},
            {"deviceId":"d","online":true,"name":"Sandbox","ephemeral":{"provider":"e2b"}}
        ]}))
        .unwrap();
        let roles = serde_json::from_value(json!({
            "machineId":"a", "roles":[{"role":"sandbox-manager","version":4,"holder":"b","held":false}],
            "cloud":[{"role":"sandbox-manager","version":4,"holder":"b","candidates":[]}]
        })).unwrap();
        let mut machines = vec![info.current()];
        presence.merge(&mut machines, &info);
        Data {
            machines,
            info: Some(info),
            presence,
            roles: Some(roles),
            ..Data::default()
        }
    }

    #[test]
    fn account_peers_are_distinct_from_current_local_and_ephemeral_machines() {
        let data = listed();
        assert!(data.removal("host", None).is_none());
        assert!(data.removal("peer", Some("b")).is_none());
        assert!(data.machine("cloud:d").is_none());
        assert_eq!(
            data.removal("cloud:c", None).unwrap().device_id.as_deref(),
            Some("c")
        );
        assert_eq!(data.held_roles("peer"), ["sandbox-manager"]);
        assert!(data.held_roles("host").is_empty());
    }

    #[test]
    fn an_offline_local_device_cannot_be_removed_by_its_server_alias() {
        let mut data = listed();
        data.presence = Presence::default();
        assert!(data.removal("cloud:c", Some("c")).is_none());
        assert!(data.removal("cloud:c", Some("b")).is_some());
    }

    #[test]
    fn removal_is_bound_to_the_reviewed_device_and_matching_account() {
        let mut data = listed();
        let target = data.removal("peer", None).unwrap();
        let info = data.info.as_mut().unwrap();
        assert!(target.matches_peer(info, &data.presence));
        data.presence.machines[1].device_id = "replacement".into();
        assert!(!target.matches_peer(info, &data.presence));
        data.presence.machines[1].device_id = "b".into();
        info.cloud_device_id = Some("wrong-account".into());
        assert!(!target.matches_peer(info, &data.presence));
        let mut machines = vec![info.current()];
        data.presence.merge(&mut machines, info);
        assert_eq!(machines.len(), 1);
    }

    #[test]
    fn server_removal_rechecks_the_exact_peer_and_rejects_ambiguous_ids() {
        let target = Removal {
            machine_id: "peer".into(),
            name: "Lab".into(),
            device_id: None,
        };
        let mut roster: Roster = serde_json::from_value(json!({
            "machines":[{"id":"peer","name":"Lab","online":false,"isCurrent":false}]
        }))
        .unwrap();
        assert!(target.matches_roster(&roster));
        roster.machines[0].is_current = true;
        assert!(!target.matches_roster(&roster));
        roster.machines[0].is_current = false;
        roster.machines.push(
            serde_json::from_value(json!({
                "id":"peer","name":"Other","online":false,"isCurrent":false
            }))
            .unwrap(),
        );
        assert!(!target.matches_roster(&roster));
    }
}
