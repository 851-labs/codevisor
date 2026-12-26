use super::{Display, Match, Route, SandboxGroup, SandboxSuspension, only, routes::CLOUD};
use crate::{
    catalog::{Profile, cloud_hosted},
    cloud::Presence,
    fields::Value,
    machine::ServerInfo,
    sandbox::{Power, Sandbox, State, valid_id},
    sandbox_api::Source,
};
use desktop_core::ConnectionId;

pub(super) struct Records {
    pub sandboxes: Vec<Sandbox>,
    pub profiles: Vec<Profile>,
}

impl Records {
    pub(super) fn suspended(
        &self,
        guest: &Route,
        presence: &Presence,
        server: Option<&Route>,
    ) -> Option<Match> {
        let device = guest.identity(presence)?;
        let owner = guest.guest_owner(device)?;
        let row = guest_record(&self.sandboxes, &guest.device, &guest.machine.id)?;
        if owner != server.map_or(CLOUD, |route| route.device.as_str())
            || device.ephemeral.as_ref()?.provider != row.provider
            || !owned_by(row, server)
            || row.state != State::Ready
            || row.placeholder_pending
            || !matches!(row.power, Some(Power::Paused | Power::Waking))
            || row
                .platform
                .as_ref()
                .is_some_and(|platform| platform != &guest.machine.platform)
        {
            return None;
        }
        match (guest.client.runner_sandbox_id(), &row.runner) {
            (None, None) if guest.machine.machine_id.as_deref().is_some_and(valid_id) => {}
            (Some(id), Some(_)) if id == row.id && row.is_cloud_runner() => {}
            _ => return None,
        }
        Some(Match {
            guest: guest.client.connection_id(),
            sandbox_id: row.id.clone(),
            display: Display::Suspended(SandboxSuspension {
                provider: row.provider.clone(),
                owner_device_id: owner.into(),
                owner: server.map(|route| route.client.connection_id()),
            }),
        })
    }

    pub(super) fn resolve(
        &self,
        guest: ConnectionId,
        info: &ServerInfo,
        presence: &Presence,
        server: Option<&Route>,
    ) -> Option<Match> {
        let device = info.cloud_device_id.as_deref()?;
        let registration = presence.machines.iter().find(|d| d.device_id == device)?;
        let origin = registration.ephemeral.as_ref()?;
        let owner = origin.owner_device_id.as_deref()?;
        let record = guest_record(&self.sandboxes, device, &info.id).filter(|s| s.active())?;
        if owner != server.map_or(CLOUD, |route| route.device.as_str())
            || origin.provider != record.provider
            || !owned_by(record, server)
            || !matches_guest(record, info, presence)
        {
            return None;
        }

        let profile = self.profile(record)?;
        let host_machine_id = match profile.provider.as_str() {
            "tart" | "apple-container" => Some(server?.machine.id.clone()),
            _ => None,
        };
        if let Some(host) = profile.values.get("machineId")
            && !matches!(host, Value::Text(id) if Some(id) == host_machine_id.as_ref())
        {
            return None;
        }
        Some(Match {
            guest,
            sandbox_id: record.id.clone(),
            display: Display::Group(SandboxGroup {
                profile_id: profile.id.clone(),
                name: profile.name.clone(),
                provider: profile.provider.clone(),
                owner_device_id: owner.to_owned(),
                owner: server.map(|route| route.client.connection_id()),
                host_machine_id,
                account_id: profile.account_id.clone(),
            }),
        })
    }

    fn profile(&self, record: &Sandbox) -> Option<&Profile> {
        let id = record.profile_id.as_deref().filter(|id| valid_id(id))?;
        let profile = only(
            self.profiles
                .iter()
                .filter(|p| p.id.eq_ignore_ascii_case(id)),
        )?;
        (profile.id == id
            && profile.source == record.source
            && profile.provider == record.provider
            && profile.account_id == record.account_id
            && profile.account_id.as_deref().is_none_or(valid_id)
            && !profile.name.trim().is_empty()
            && !profile.name.contains(char::is_control))
        .then_some(profile)
    }
}

pub(super) fn guest_record<'a>(
    rows: &'a [Sandbox],
    device: &str,
    server: &str,
) -> Option<&'a Sandbox> {
    let alias = format!("cloud:{device}");
    let claims = |id: &str| id.eq_ignore_ascii_case(device);
    let record = only(rows.iter().filter(|s| {
        s.device_id.as_deref().is_some_and(claims)
            || s.machine_id.as_deref().is_some_and(|id| {
                id.eq_ignore_ascii_case(server) || id.eq_ignore_ascii_case(&alias)
            })
            || s.replacing_device.as_deref().is_some_and(claims)
            || s.previous_device_ids.iter().any(|id| claims(id))
    }))?;
    let exact = record.device_id.as_deref() == Some(device)
        && record
            .machine_id
            .as_ref()
            .is_none_or(|id| id == server || id == &alias);
    if !exact
        || !valid_id(&record.id)
        || record.archived_at.is_some()
        || record.destroying_for_archive
        || record.replacing_device.is_some()
        || record.previous_device_ids.iter().any(|id| claims(id))
    {
        return None;
    }
    only(
        rows.iter()
            .filter(|s| s.id.eq_ignore_ascii_case(&record.id)),
    )
}

pub(super) fn owned_by(record: &Sandbox, server: Option<&Route>) -> bool {
    match server {
        Some(route) => {
            record.source == Source::Server
                && !cloud_hosted(&record.provider)
                && record.created_on.as_ref() == Some(&route.machine.id)
        }
        None => {
            record.source == Source::Cloud
                && cloud_hosted(&record.provider)
                && record.created_on.as_deref() == Some(CLOUD)
        }
    }
}

fn matches_guest(record: &Sandbox, info: &ServerInfo, presence: &Presence) -> bool {
    if record
        .platform
        .as_ref()
        .is_some_and(|os| os != &info.platform)
    {
        return false;
    }
    match (&info.runner_sandbox, &record.runner) {
        (None, None) => info.machine_id.as_deref().is_some_and(valid_id),
        (Some(_), Some(runner)) => {
            info.machine_id.is_none()
                && record
                    .verify_runner(info, presence, &runner.project_id)
                    .is_ok()
        }
        _ => false,
    }
}
