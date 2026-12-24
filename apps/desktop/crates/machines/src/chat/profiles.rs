use super::{
    ChatAvailability, ChatMachine, ChatMachines, Creator, Host, SandboxProfile, machines::Peers,
};
use crate::{
    CloudSession,
    api::Data,
    catalog::{Catalog, Profile, ProfileStatus, cloud_hosted},
    fields::{Kind, Value},
    sandbox_api::Source,
};
use anyhow::{Context, Result, ensure};
use std::collections::HashSet;

#[derive(Default)]
pub(super) struct Placement<'a> {
    pub id: Option<&'a str>,
    capability: Option<&'a str>,
    required: bool,
}

impl Catalog {
    pub(super) fn placement<'a>(&'a self, profile: &'a Profile) -> Placement<'a> {
        let Some(vendor) = self.vendor(&profile.provider) else {
            return Placement::default();
        };
        let machine = |field: &&crate::fields::Field| field.kind == Kind::Machine;
        let provider = vendor.account_fields.iter().find(machine);
        let account = profile
            .account_id
            .as_deref()
            .and_then(|id| self.account(id));
        let host = account.and_then(|account| self.host(account));
        let setting = vendor.profile_fields.iter().find(machine);
        let field = if host.is_some() {
            provider
        } else {
            setting.or(provider)
        };
        let id = host.or_else(|| match profile.values.get(&setting?.key)? {
            Value::Text(id) => Some(id.as_str()),
            _ => None,
        });
        Placement {
            id: id.filter(|name| !name.trim().is_empty()),
            capability: field.and_then(|field| field.capability.as_deref()),
            required: field.is_some_and(|field| field.required),
        }
    }
}

impl ChatMachines {
    pub(super) fn add_profiles(
        &mut self,
        data: &Data,
        composer: &Host,
        cloud: Option<&CloudSession>,
        peers: &Peers,
    ) {
        let mut seen = HashSet::new();
        for profile in &data.catalog.profiles {
            if profile.id.trim().is_empty() || !seen.insert(&profile.id) {
                continue;
            }
            let placement = data.catalog.placement(profile);
            let host_id = placement.id.unwrap_or(&composer.info.id);
            let machine = self.machine(host_id);
            let host = if host_id == composer.info.id {
                Some(composer)
            } else {
                peers.get(host_id).map(|peer| &peer.host)
            };
            let mut choice = SandboxProfile::from_profile(&data.catalog, profile, &placement);
            if placement.id.is_some() {
                choice.host_name = machine.map(|m| m.name.clone());
            }
            choice.availability =
                availability(data, profile, &placement, machine, peers, cloud.is_some());
            if matches!(
                choice.availability,
                ChatAvailability::Available | ChatAvailability::Full(_)
            ) && let Some(host) = host
            {
                self.creators.insert(
                    choice.id.clone(),
                    Creator {
                        composer: composer.clone(),
                        host: host.clone(),
                        cloud: cloud.cloned(),
                        source: if choice.runs_in_cloud && cloud.is_some() {
                            Source::Cloud
                        } else {
                            profile.source
                        },
                        profile: choice.clone(),
                    },
                );
            }
            self.profiles.push(choice);
        }
    }
}

impl Profile {
    pub(crate) fn waits_for_send(&self) -> bool {
        let desktop = matches!(
            self.values.get("platform"),
            Some(Value::Text(platform)) if matches!(platform.as_str(), "darwin" | "win32")
        );
        match self.provider.as_str() {
            "runpod" => true,
            "instabox" | "daytona" => desktop,
            _ => false,
        }
    }
}

impl SandboxProfile {
    pub(crate) fn verify_target(&self, catalog: &Catalog) -> Result<()> {
        let mut matching = catalog.profiles.iter().filter(|p| p.id == self.id);
        let profile = matching
            .next()
            .context("The sandbox profile was removed.")?;
        let placement = catalog.placement(profile);
        ensure!(
            matching.next().is_none()
                && self.same_target(&Self::from_profile(catalog, profile, &placement)),
            "The sandbox profile changed. Refresh before trying again."
        );
        ensure!(
            catalog.profile_problem(profile).is_none()
                && self
                    .capability
                    .as_ref()
                    .is_none_or(|c| catalog.vendors.capabilities.contains(c)),
            "This sandbox profile is no longer available."
        );
        Ok(())
    }

    pub(crate) fn verify(&self, catalog: &Catalog) -> Result<()> {
        self.verify_target(catalog)?;
        ensure!(
            catalog
                .availability
                .iter()
                .filter(|a| a.profile_id == self.id)
                .all(|a| disabled(a).is_none()),
            "This sandbox profile is no longer available."
        );
        Ok(())
    }

    pub(crate) fn same_target(&self, other: &Self) -> bool {
        self.id == other.id
            && self.name == other.name
            && self.provider == other.provider
            && self.account_id == other.account_id
            && self.host_machine_id == other.host_machine_id
            && self.capability == other.capability
            && self.machine_noun == other.machine_noun
            && self.waits_for_send == other.waits_for_send
            && self.runs_in_cloud == other.runs_in_cloud
    }

    fn from_profile(catalog: &Catalog, profile: &Profile, placement: &Placement<'_>) -> Self {
        let vendor = catalog.vendor(&profile.provider);
        let account = profile
            .account_id
            .as_deref()
            .and_then(|id| catalog.account(id))
            .filter(|a| a.provider == profile.provider);
        let machine_noun = vendor.map_or("sandbox", |vendor| &vendor.sandbox_noun);
        Self {
            id: profile.id.clone(),
            name: profile.name.clone(),
            provider: profile.provider.clone(),
            machine_noun: machine_noun.to_owned(),
            account_id: profile.account_id.clone(),
            account_name: account
                .and_then(|a| a.identity.as_ref().or(a.label.as_ref()))
                .cloned(),
            host_machine_id: placement.id.map(str::to_owned),
            host_name: None,
            capability: placement.capability.map(str::to_owned),
            runs_in_cloud: cloud_hosted(&profile.provider),
            waits_for_send: profile.waits_for_send(),
            availability: ChatAvailability::Checking,
        }
    }
}

fn availability(
    data: &Data,
    profile: &Profile,
    placement: &Placement<'_>,
    machine: Option<&ChatMachine>,
    peers: &Peers,
    signed_in: bool,
) -> ChatAvailability {
    use ChatAvailability::*;
    if let Some(reason) = data.catalog.profile_problem(profile) {
        return Unavailable(reason.into());
    }
    if signed_in && !data.cloud_connected() {
        return Unavailable("Couldn’t verify this machine’s Cloud account.".into());
    }
    if profile.source == Source::Cloud && !cloud_hosted(&profile.provider) {
        return Unavailable("This profile can’t run in Cloud.".into());
    }
    if cloud_hosted(&profile.provider) && data.enablement_required() {
        return Unavailable("Enable Sandboxes in Settings.".into());
    }
    if placement.required && placement.id.is_none() {
        return Unavailable("Choose a host in Sandbox Settings.".into());
    }
    let Some(host) = machine.filter(|m| m.is_available()) else {
        return Unavailable("The sandbox host isn’t connected.".into());
    };
    if host.device_id.is_none() {
        return Unavailable("Connect this machine to your Codevisor account first.".into());
    }
    let unsupported = placement
        .capability
        .is_some_and(|capability| !host.can_host(capability));
    let cannot_run = || Unavailable(format!("{} can’t run this sandbox profile.", host.name));
    let answers = if host.is_current {
        &data.catalog.availability
    } else {
        let Some(answer) = peers
            .get(&host.id)
            .and_then(|peer| peer.availability.as_ref())
        else {
            return if unsupported {
                cannot_run()
            } else {
                Unavailable("Couldn’t verify sandbox availability. Refresh to try again.".into())
            };
        };
        &answer.profiles
    };
    let status = answers
        .iter()
        .find(|status| status.profile_id == profile.id);
    if let Some(reason) = status.and_then(disabled) {
        return reason;
    }
    if unsupported {
        return cannot_run();
    }
    Available
}

fn disabled(answer: &ProfileStatus) -> Option<ChatAvailability> {
    let reason = answer
        .disabled_reason
        .clone()
        .filter(|s| !s.trim().is_empty());
    if answer.full {
        return Some(ChatAvailability::Full(
            reason.unwrap_or_else(|| "At capacity".into()),
        ));
    }
    reason.map(ChatAvailability::Unavailable)
}
