use super::{Remotes, Roster, Status, Trust};
use crate::{MachineAccess, MachineLabel};
use std::collections::BTreeMap;

impl Remotes {
    pub fn access(&self, roster: &Roster, local: Option<&str>) -> Option<MachineAccess> {
        let endpoint = self.endpoint.as_ref()?;
        let pins = self.pins.as_ref().ok()?;
        if !endpoint.config.enabled(endpoint.direct) {
            return None;
        }
        let changed_keys = roster
            .registrations()
            .filter(|machine| Some(machine.id()) != local)
            .filter(|machine| matches!(pins.trust(machine), Trust::Changed(_)))
            .map(|machine| machine.id().to_owned())
            .collect();
        let verified_keys: BTreeMap<_, _> = roster
            .registrations()
            .filter(|machine| Some(machine.id()) != local)
            .filter_map(|machine| {
                let Trust::Verified(pin) = pins.trust(machine) else {
                    return None;
                };
                use aws_lc_rs::digest;
                let key = hex::encode(digest::digest(&digest::SHA256, pin.as_bytes()));
                Some((machine.id().to_owned(), key))
            })
            .collect();
        let labels = roster
            .machines()
            .filter(|m| Some(m.id()) == local || verified_keys.contains_key(m.id()))
            .map(|m| {
                (
                    m.id().to_owned(),
                    MachineLabel {
                        server: m.target.server_id().map(str::to_owned),
                        name: m.name.clone(),
                        icon: m.icon.clone(),
                    },
                )
            })
            .collect();
        Some(MachineAccess {
            local_device_id: local.map(str::to_owned),
            changed_keys,
            connectable: roster
                .registrations()
                .filter(|machine| {
                    Some(machine.id()) != local
                        && machine.ephemeral.is_none()
                        && matches!(self.status(machine), Status::Connect | Status::Retry)
                })
                .map(|machine| machine.id().to_owned())
                .collect(),
            labels,
            verified_keys,
            sandboxes: roster
                .registrations()
                .filter_map(|machine| Some((machine.id().to_owned(), machine.ephemeral.clone()?)))
                .collect(),
        })
    }
}
