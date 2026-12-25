use crate::{
    MachineEvent, MachinesPane, Page,
    cloud::{Device, Presence},
    machine::{Machine, ServerInfo},
    sandbox::{Sandbox, valid_id},
};
use anyhow::{Context as _, Result, ensure};
use gpui::{Context, EventEmitter};
use std::collections::BTreeSet;

#[derive(Clone, Default, PartialEq, Eq)]
pub struct RemoteAccess {
    pub local_device_id: Option<String>,
    pub changed_keys: BTreeSet<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MachineRequest {
    ReviewKey {
        device_id: String,
    },
    OpenRemote {
        device_id: String,
        destination: RemoteDestination,
    },
    Disconnected {
        device_id: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RemoteDestination {
    Machine,
    Desktop,
    DesktopSetup,
    SandboxDesktop {
        sandbox_id: String,
    },
    Workspace {
        sandbox_id: String,
        workspace_id: String,
    },
    Project {
        sandbox_id: String,
        project_id: String,
    },
}

impl EventEmitter<MachineRequest> for MachinesPane {}

impl Sandbox {
    pub fn project_destination(&self) -> Option<RemoteDestination> {
        if !self.active() {
            return None;
        }
        if self.runner.is_some() {
            self.guest_project_id()?;
            if self.workspace_id.as_deref().is_some_and(|id| !valid_id(id)) {
                return None;
            }
        }
        let sandbox_id = self.id.clone();
        if let Some(workspace_id) = self.workspace_id.as_ref().filter(|id| !id.is_empty()) {
            Some(RemoteDestination::Workspace {
                sandbox_id,
                workspace_id: workspace_id.clone(),
            })
        } else {
            Some(RemoteDestination::Project {
                sandbox_id,
                project_id: self.guest_project_id()?.to_owned(),
            })
        }
    }

    pub fn verified_device<'a>(
        &self,
        info: &ServerInfo,
        presence: &'a Presence,
    ) -> Option<&'a Device> {
        if !self.active() || !presence.matches(info) {
            return None;
        }
        if self.runner.is_some() {
            return self
                .runner_registration(info, presence)
                .filter(|device| device.online && device.tunnel.is_some());
        }
        let machine = self.machine_id.as_deref();
        let id = self
            .device_id
            .as_deref()
            .or_else(|| machine?.strip_prefix("cloud:"));
        presence.machines.iter().find(|device| {
            device.online
                && device.tunnel.is_some()
                && Some(&device.device_id) != info.cloud_device_id.as_ref()
                && device
                    .ephemeral
                    .as_ref()
                    .is_some_and(|e| e.provider == self.provider)
                && id.is_none_or(|id| id == device.device_id)
                && machine.is_none_or(|mid| device.identifies(mid))
                && (id.is_some() || machine.is_some())
        })
    }

    pub(super) fn verified_open(
        &self,
        current: &Self,
        info: &ServerInfo,
        presence: &Presence,
        destination: &RemoteDestination,
    ) -> Result<String> {
        let device = current
            .verified_device(info, presence)
            .context("Sandbox offline.")?;
        let reviewed = self.verified_device(info, presence);
        ensure!(
            self.id == current.id
                && self.source == current.source
                && self.runner == current.runner
                && Some(&device.device_id) == reviewed.map(|d| &d.device_id),
            "The sandbox machine changed."
        );
        if self.runner.is_some() {
            ensure!(
                self.created_at == current.created_at
                    && self.project_id == current.project_id
                    && self.workspace_id == current.workspace_id,
                "The sandbox workspace changed."
            );
        }
        let desktop = current.runner.is_none()
            && matches!(destination, RemoteDestination::SandboxDesktop { sandbox_id } if *sandbox_id == current.id);
        ensure!(
            desktop
                || (self.project_destination().as_ref() == Some(destination)
                    && current.project_destination().as_ref() == Some(destination)),
            "The sandbox workspace changed."
        );
        Ok(device.device_id.clone())
    }
}

impl RemoteAccess {
    pub(crate) fn changed_server(
        &self,
        client: &desktop_core::Client,
        info: &ServerInfo,
    ) -> Option<&str> {
        if !client.is_remote() {
            return None;
        }
        self.changed_keys
            .get(info.cloud_device_id.as_deref()?)
            .map(String::as_str)
    }

    pub(crate) fn request(
        &self,
        device_id: &str,
        destination: RemoteDestination,
    ) -> MachineRequest {
        let device_id = device_id.to_owned();
        if self.changed_keys.contains(&device_id) {
            MachineRequest::ReviewKey { device_id }
        } else {
            MachineRequest::OpenRemote {
                device_id,
                destination,
            }
        }
    }
}

impl MachinesPane {
    pub fn settings_connection(&self) -> desktop_core::ConnectionId {
        self.api.server.connection_id()
    }

    pub fn set_local_client(
        &mut self,
        client: Option<desktop_core::Client>,
        cx: &mut Context<Self>,
    ) {
        let local = client.filter(|c| !c.is_remote());
        if self.api.local_connection() != local.as_ref().map(desktop_core::Client::connection_id) {
            self.network_status = Default::default();
            self.withdraw_network_update();
        }
        self.api.local = local;
        let source = settings_source(&self.primary, self.api.local.as_ref(), self.sandboxes);
        if self.settings_connection() != source.connection_id() {
            self.api.server = source.clone();
            self.write = None;
            self.data = Default::default();
            self.loaded = false;
            self.show(Page::Main, cx);
            self.refresh(cx);
        }
        cx.notify();
    }

    pub fn set_remote_access(&mut self, access: Option<RemoteAccess>, cx: &mut Context<Self>) {
        if self.remote != access {
            self.remote = access;
            if self.suspend_if_key_changed(cx) {
                return;
            }
            self.update_host_choices();
            cx.notify();
        }
    }

    pub(super) fn suspend_if_key_changed(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(device_id) = self
            .remote
            .as_ref()
            .and_then(|access| access.changed_server(&self.api.server, self.data.info.as_ref()?))
        else {
            return false;
        };
        let page = Page::KeyReview(device_id.to_owned());
        self.write = None;
        self.data.hosts.clear();
        self.show(page, cx);
        true
    }

    pub fn set_local_network(&mut self, network: desktop_ui::LocalNetwork, cx: &mut Context<Self>) {
        if self.network != network {
            self.withdraw_network_update();
            self.network = network;
            self.network_status = Default::default();
            cx.notify();
        }
    }

    pub(super) fn changed_key(&self, machine: &Machine) -> bool {
        self.remote.as_ref().is_some_and(|access| {
            self.data
                .device(machine)
                .is_some_and(|device| access.changed_keys.contains(&device.device_id))
        })
    }

    pub(super) fn remote_available(&self, machine: &Machine) -> bool {
        let Some(access) = &self.remote else {
            return false;
        };
        !machine.is_current
            && machine.ephemeral.is_none()
            && self.data.device(machine).is_some_and(|d| {
                d.online
                    && d.ephemeral.is_none()
                    && d.tunnel.is_some()
                    && Some(&d.device_id) != access.local_device_id.as_ref()
            })
    }

    pub(super) fn review_key(&self, id: &str, cx: &mut Context<Self>) {
        if let Some(machine) = self.data.machine(id)
            && self.changed_key(machine)
            && let Some(device) = self.data.device(machine)
        {
            cx.emit(MachineRequest::ReviewKey {
                device_id: device.device_id.clone(),
            });
        }
    }

    pub(super) fn open_remote(
        &self,
        id: &str,
        destination: RemoteDestination,
        cx: &mut Context<Self>,
    ) {
        let Some(machine) = self.data.machine(id).filter(|m| m.online) else {
            return;
        };
        if self.changed_key(machine) {
            self.review_key(id, cx);
        } else if self.remote_available(machine)
            && let Some(access) = &self.remote
            && let Some(device) = self.data.device(machine)
        {
            cx.emit(access.request(&device.device_id, destination));
        } else if destination == RemoteDestination::Desktop && machine.is_current {
            cx.emit(MachineEvent::Desktop(id.to_owned()));
        }
    }

    pub(super) fn open_sandbox_remote(
        &mut self,
        id: &str,
        destination: RemoteDestination,
        cx: &mut Context<Self>,
    ) {
        let Some(sandbox) = self.data.sandbox(id).filter(|s| s.active()) else {
            return;
        };
        if self.remote.is_none()
            || self.write.is_some()
            || self.confirmation.is_some()
            || !self.data.cloud_connected()
            || (sandbox.runner.is_some() && !self.data.runner_access())
        {
            return;
        }
        let Some(origin) = self.data.info.clone() else {
            return;
        };
        let api = self.api.clone();
        let expected = sandbox.clone();
        self.error = None;
        self.read = Some(desktop_ui::run(
            cx,
            async move {
                let (current, (info, presence), ()) = tokio::try_join!(
                    expected.source.sandbox(&api, &expected.id),
                    api.cloud_identity(),
                    async {
                        if expected.runner.is_some() {
                            ensure!(
                                api.session()?.consent(None).await?.agreed,
                                "Enable Sandboxes in Settings."
                            );
                        }
                        Ok(())
                    }
                )?;
                ensure!(
                    info.id == origin.id
                        && info.cloud_device_id == origin.cloud_device_id
                        && info.machine_id == origin.machine_id
                        && info.runner_sandbox == origin.runner_sandbox,
                    "The connected machine changed."
                );
                let device = expected.verified_open(&current, &info, &presence, &destination)?;
                Ok((device, destination))
            },
            |pane, result, cx| {
                pane.read = None;
                if let Ok((device_id, destination)) = result
                    && let Some(access) = &pane.remote
                    && access.local_device_id.as_ref() != Some(&device_id)
                {
                    cx.emit(access.request(&device_id, destination));
                } else {
                    pane.error = Some("Couldn’t verify the sandbox and its online machine. Refresh before trying again.".into());
                }
            },
        ));
        cx.notify();
    }
}

fn settings_source<'a>(
    primary: &'a desktop_core::Client,
    local: Option<&'a desktop_core::Client>,
    sandboxes: bool,
) -> &'a desktop_core::Client {
    if sandboxes
        && primary.is_relayed()
        && let Some(local) = local.filter(|c| !c.is_remote())
    {
        return local;
    }
    primary
}

#[cfg(test)]
mod settings_sources {
    use super::settings_source;
    use desktop_core::Client;

    #[test]
    fn only_relay_sandbox_settings_follow_an_available_local_server() {
        let local = Client::new("http://127.0.0.1:3054", None).unwrap();
        let remote = Client::remote("http://127.0.0.1:3055", "test".into()).unwrap();
        let direct = Client::new("https://server.example.test", None).unwrap();
        for (primary, candidate, sandboxes, expected) in [
            (&remote, Some(&local), true, &local),
            (&remote, Some(&local), false, &remote),
            (&remote, None, true, &remote),
            (&remote, Some(&direct), true, &remote),
            (&direct, Some(&local), true, &direct),
            (&local, Some(&direct), true, &local),
        ] {
            assert_eq!(
                settings_source(primary, candidate, sandboxes).connection_id(),
                expected.connection_id()
            );
        }
    }
}
