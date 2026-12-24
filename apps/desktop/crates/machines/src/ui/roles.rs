use super::*;
use crate::machine::{Machine, date};

impl View<'_, '_> {
    pub(super) fn machine_roles(&self, machine: &Machine) -> Option<Div> {
        let data = &self.pane.data;
        let roles = data.roles.as_ref()?;
        let held = data.held_roles(&machine.id);
        let device = data.role_device(machine);
        let mut rows = Vec::new();
        if !held.is_empty() {
            rows.push(self.line("Held roles", held.join(", ")));
        }
        for role in &roles.cloud {
            if held.contains(&role.role.as_str()) {
                continue;
            }
            if let Some(candidate) = role
                .candidates
                .iter()
                .find(|c| Some(c.device_id.as_str()) == device)
            {
                let status = match candidate.rank {
                    Some(rank) => format!("Candidate · rank {rank}"),
                    None => "Candidate".into(),
                };
                rows.push(self.line(role.role.clone(), status));
            }
        }
        (!rows.is_empty()).then(|| self.section("Machine Roles", rows))
    }

    pub(super) fn roles(&self) -> Div {
        let Some(roles) = &self.pane.data.roles else {
            return self.note("Machine roles are unavailable on this server.");
        };
        let mut rows = Vec::new();
        for role in &roles.roles {
            let holder = if role.held {
                "This machine".into()
            } else {
                roles.holder(role.holder.as_deref())
            };
            rows.push(self.line(role.role.clone(), format!("{holder} · v{}", role.version)));
        }
        if rows.is_empty() {
            rows.push(self.note("No machine roles"));
        }
        let mut body = self.stack().child(self.section("Machine Roles", rows));
        if roles.cloud_error.is_some() {
            body = body.child(
                self.note("Cloud roles are unavailable. Check the machine’s Cloud connection."),
            );
        }
        for role in &roles.cloud {
            let mut rows = vec![self.line("Holder", roles.holder(role.holder.as_deref()))];
            if let Some(expires) = &role.lease_expires_at {
                rows.push(self.line("Lease expires", date(expires)));
            }
            if role.handing_off {
                rows.push(self.note("Handing off…"));
            }
            for candidate in &role.candidates {
                let mut detail = match candidate.availability.as_str() {
                    "always-on" => "Always on",
                    "portable" => "Portable",
                    "ephemeral" => "Temporary",
                    other => other,
                }
                .to_owned();
                if let Some(rank) = candidate.rank {
                    detail.push_str(&format!(" · rank {rank}"));
                }
                if candidate.recent_drops > 0 {
                    let noun = if candidate.recent_drops == 1 {
                        "disconnect"
                    } else {
                        "disconnects"
                    };
                    detail.push_str(&format!(" · {} recent {noun}", candidate.recent_drops));
                }
                if candidate.online
                    && let Some(since) = &candidate.online_since
                {
                    detail.push_str(&format!(" · Online since {}", date(since)));
                }
                let status = if candidate.online {
                    "Online"
                } else {
                    "Offline"
                };
                rows.push(
                    row()
                        .gap(px(10.))
                        .child(self.pair(roles.holder(Some(&candidate.device_id)), detail))
                        .when(role.holder.as_ref() == Some(&candidate.device_id), |line| {
                            line.child(self.note("Holder"))
                        })
                        .child(self.badge(status, candidate.online, false)),
                );
            }
            body =
                body.child(self.section(format!("{} · Cloud v{}", role.role, role.version), rows));
        }
        body
    }
}
