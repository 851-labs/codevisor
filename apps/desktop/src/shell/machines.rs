mod bots;
mod reconnect;
mod recovery;
mod runner;
mod sandboxes;
use super::{Shell, remember::Persistence};
use desktop_account::MachineAccess;
use desktop_core::Client;
use desktop_machines::{MachineRequest, RemoteAccess, RemoteDestination, SandboxHost};
use gpui::{App, Context, Window};
pub(super) use recovery::Arrival;

#[derive(Default)]
pub(super) struct Machines {
    access: Option<MachineAccess>,
    opening: Option<Opening>,
    reconnect: reconnect::Reconnect,
    recovery: recovery::Recovery,
    runner: Option<runner::Recovery>,
    groups: sandboxes::Catalog,
    bot_guests: bots::Catalog,
    refresh: Option<gpui::Task<()>>,
}

#[derive(Clone, Default)]
pub(crate) struct Routes {
    pub local: Option<Client>,
    pub devices: std::collections::HashMap<desktop_core::ConnectionId, String>,
    pub peers: Vec<(String, Client)>,
    pub access: Option<RemoteAccess>,
    pub direct: Option<bool>,
    pub account: Option<String>,
}

pub(super) struct Opening {
    pub device: String,
    pub target: OpenTarget,
}

pub(super) enum OpenTarget {
    Show(RemoteDestination),
    Draft(desktop_core::ConnectionId),
    Restore,
}

fn sandbox_id(destination: &RemoteDestination) -> Option<&str> {
    match destination {
        RemoteDestination::Project { sandbox_id, .. }
        | RemoteDestination::Workspace { sandbox_id, .. }
        | RemoteDestination::SandboxDesktop { sandbox_id } => Some(sandbox_id),
        _ => None,
    }
}

impl Machines {
    pub(super) fn connecting(&self, device: &str) -> bool {
        self.reconnect.dialing.contains(device)
            || self.reconnect.verifying.contains_key(device)
            || self.opening.as_ref().is_some_and(|o| o.device == device)
    }

    fn take(&mut self, device: &str) -> Option<Opening> {
        self.opening.take_if(|request| request.device == device)
    }
}

impl Routes {
    pub fn approved(&self, id: &str, client: &Client) -> bool {
        self.lookup(id)
            .is_some_and(|peer| peer.connection_id() == client.connection_id())
    }

    pub fn settings_peers(&self, id: &str, client: &Client) -> Vec<(String, Client)> {
        if self.approved(id, client) {
            return self.peers.clone();
        }
        if !client.is_remote() {
            return vec![(id.to_owned(), client.clone())];
        }
        Vec::new()
    }

    pub fn lookup(&self, machine: &str) -> Option<Client> {
        let mut matches = self
            .peers
            .iter()
            .filter(|(id, _)| id.eq_ignore_ascii_case(machine));
        let (id, client) = matches.next()?;
        (id == machine && matches.next().is_none()).then(|| client.clone())
    }

    pub fn resource_client(
        &self,
        host: &str,
        source: &Client,
        target: Option<&str>,
    ) -> Option<Client> {
        let Some(target) = target.filter(|id| *id != host) else {
            return Some(source.clone());
        };
        if target.trim().is_empty() || self.lookup(host)?.connection_id() != source.connection_id()
        {
            return None;
        }
        let client = self.lookup(target)?;
        (client.connection_id() != source.connection_id()).then_some(client)
    }

    pub async fn hosts(self, current: desktop_core::ConnectionId) -> Vec<SandboxHost> {
        let mut hosts = Vec::new();
        for (_, peer) in self.peers {
            if peer.connection_id() != current
                && let Ok(host) = SandboxHost::load(&peer).await
            {
                hosts.push(host);
            }
        }
        hosts
    }
}

impl Shell {
    pub(super) fn retire_relay(
        &mut self,
        device: &str,
        connection: desktop_core::ConnectionId,
        cx: &mut Context<Self>,
    ) {
        if self.account.as_ref().is_some_and(|account| {
            account.update(cx, |pane, cx| {
                pane.reject_relay_identity(device, connection, cx)
            })
        }) {
            self.forget_bot_lists(|owner| owner.device() == Some(device), cx);
            self.publish_saved_bots(cx);
            self.machines.reconnect.reject_identity(device);
            self.machines.recovery.forget(device);
        }
    }

    pub(super) fn dev_client(&self, cx: &App) -> Option<Client> {
        let origin = std::env::var("CODEVISOR_DESKTOP_DEVELOPMENT_ORIGIN").ok()?;
        self.desks
            .iter()
            .map(|s| s.desk.read(cx).connected_client())
            .find(|client| !client.is_remote() && client.base_url() == origin)
    }

    pub(super) fn configure_machines(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let access = self
            .machines
            .access
            .as_ref()
            .filter(|_| self.cloud.is_some());
        let local = self.dev_client(cx);
        let mut peers = Vec::new();
        let mut devices = std::collections::HashMap::new();
        for server in &self.desks {
            let desk = server.desk.read(cx);
            let client = desk.connected_client();
            let trusted = server.device.as_ref().is_some_and(|device| {
                self.owns_relay(device, &client, cx)
                    && access.is_some_and(|access| !access.changed_keys.contains(device))
            });
            if trusted
                || local
                    .as_ref()
                    .is_some_and(|c| c.connection_id() == client.connection_id())
            {
                let device = server
                    .device
                    .as_ref()
                    .or_else(|| access?.local_device_id.as_ref());
                if let Some(device) = device {
                    devices.insert(client.connection_id(), device.clone());
                }
                peers.push((desk.machine_id().to_owned(), client));
            }
        }
        let skill_peers = peers
            .iter()
            .filter(|(_, client)| {
                !devices
                    .get(&client.connection_id())
                    .is_some_and(|device| access.is_some_and(|a| a.sandboxes.contains_key(device)))
            })
            .cloned()
            .collect();
        desktop_settings::SettingsPane::set_skill_connections(
            self.cloud.as_ref().map(|c| &c.settings),
            skill_peers,
            cx,
        );
        let routes = Routes {
            local,
            devices,
            peers,
            access: access.map(|a| RemoteAccess {
                local_device_id: a.local_device_id.clone(),
                changed_keys: a.changed_keys.clone(),
            }),
            direct: access.map(|_| self.profile.read(cx).preferences.direct_paths),
            account: access.and_then(|_| self.account.as_ref()?.read(cx).selection_scope()),
        };
        let candidates = self
            .desks
            .iter()
            .map(|server| {
                let desk = server.desk.read(cx);
                (
                    desk.connected_client().connection_id(),
                    desk.machine().clone(),
                    server.desk.downgrade(),
                )
            })
            .collect::<Vec<_>>();
        let endpoints = self.sandbox_endpoints(&routes, cx);
        self.configure_sandbox_groups(endpoints.clone(), cx);
        for server in &self.desks {
            server.desk.update(cx, |desk, cx| {
                desk.set_routes(routes.clone(), &candidates, w, cx)
            });
        }
        self.configure_guest_bots(endpoints, cx);
        self.publish_saved_bots(cx);
    }

    pub(super) fn machine_access(
        &mut self,
        access: Option<MachineAccess>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.machines.access != access {
            self.machines.access = access;
            self.configure_machines(w, cx);
        }
    }

    pub(super) fn network_changed(&self, cx: &mut Context<Self>) {
        desktop_settings::SettingsPane::sync_plugin_consent(
            self.cloud.as_ref().map(|cloud| &cloud.settings),
            cx,
        );
        if let Some(account) = &self.account {
            account.update(cx, |account, cx| account.network_changed(cx));
        }
    }

    pub(super) fn machine_request(
        &mut self,
        request: &MachineRequest,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(account) = self.account.clone().filter(|_| self.cloud.is_some()) else {
            return;
        };
        match request {
            MachineRequest::ReviewKey { device_id } => {
                if account.update(cx, |pane, cx| pane.review_machine_key(device_id, cx)) {
                    self.show_account(w, cx);
                } else {
                    self.warning = Some(
                        "The machine changed. Refresh Machines to review its current key.".into(),
                    );
                }
            }
            MachineRequest::OpenRemote {
                device_id,
                destination,
            } => {
                if self.machines.opening.is_some() || self.machines.reconnect.explicit_pending() {
                    self.warning =
                        Some("Another machine is connecting. Try again when it’s ready.".into());
                    cx.notify();
                    return;
                }
                let requested = sandbox_id(destination).is_none()
                    && self.machines.reconnect.dialing.contains(device_id)
                    || account.update(cx, |pane, cx| {
                        pane.connect_machine(device_id, sandbox_id(destination), cx)
                    });
                if requested {
                    self.machines.cancel_return();
                    self.machines.opening = Some(Opening {
                        device: device_id.clone(),
                        target: OpenTarget::Show(destination.clone()),
                    });
                } else if account.update(cx, |pane, cx| pane.review_machine_key(device_id, cx)) {
                    self.show_account(w, cx);
                } else {
                    self.warning = Some(
                        "This machine isn’t ready to connect. Refresh Machines and try again."
                            .into(),
                    );
                }
            }
            MachineRequest::Disconnected { device_id } => {
                self.forget_bot_lists(|owner| owner.device() == Some(device_id), cx);
                account.update(cx, |pane, cx| pane.forget_machine(device_id, cx));
                self.machines.recovery.forget(device_id);
                self.remote_disconnected(device_id, w, cx);
                self.machines.reconnect.reject_identity(device_id);
                self.network_changed(cx);
            }
            MachineRequest::DirectPathsChanged(allowed) => {
                #[cfg(feature = "relay")]
                {
                    self.profile.update(cx, |profile, _| {
                        profile.preferences.direct_paths = *allowed;
                        profile.save();
                    });
                    account.update(cx, |pane, cx| pane.set_direct_paths_allowed(*allowed, cx));
                    self.configure_machines(w, cx);
                }
                #[cfg(not(feature = "relay"))]
                let _ = allowed;
            }
        }
        cx.notify();
    }

    pub(super) fn connect_draft(
        &mut self,
        source: desktop_core::ConnectionId,
        device: &str,
        sandbox: Option<&str>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(account) = self.account.clone().filter(|_| self.cloud.is_some()) else {
            self.draft_connection_error(
                source,
                device,
                "Sign in to Codevisor Cloud to connect.",
                cx,
            );
            return;
        };
        if self.machines.opening.as_ref().is_some_and(|opening| {
            opening.target.source() == Some(source) && opening.device == device
        }) {
            return;
        }
        if self.machines.opening.is_some() || self.machines.reconnect.explicit_pending() {
            self.draft_connection_error(
                source,
                device,
                "Another connection is in progress. Try again when it’s ready.",
                cx,
            );
            return;
        }
        let approved = self
            .desks
            .iter()
            .find(|server| server.desk.read(cx).connected_client().connection_id() == source)
            .is_some_and(|server| server.desk.read(cx).can_connect_draft());
        if !approved {
            self.draft_connection_error(
                source,
                device,
                "Reconnect the source machine before switching.",
                cx,
            );
            return;
        }
        if sandbox.is_none() && self.machines.reconnect.dialing.contains(device)
            || account.update(cx, |pane, cx| pane.connect_machine(device, sandbox, cx))
        {
            self.machines.opening = Some(Opening {
                target: OpenTarget::Draft(source),
                device: device.to_owned(),
            });
        } else if account.update(cx, |pane, cx| pane.review_machine_key(device, cx)) {
            self.draft_connection_error(
                source,
                device,
                "Review the machine’s key before retrying.",
                cx,
            );
            self.show_account(w, cx);
        } else {
            account.update(cx, |pane, cx| pane.network_changed(cx));
            self.draft_connection_error(
                source,
                device,
                "The machine isn’t ready. Refresh Machines and try again.",
                cx,
            );
        }
    }

    pub(super) fn draft_connection_error(
        &self,
        source: desktop_core::ConnectionId,
        device: &str,
        message: &str,
        cx: &mut Context<Self>,
    ) {
        if let Some(owner) = self
            .desks
            .iter()
            .find(|s| s.desk.read(cx).connected_client().connection_id() == source)
        {
            owner
                .desk
                .update(cx, |desk, cx| desk.connection_failed(device, message, cx));
        }
    }

    pub(super) fn remote_connected(
        &mut self,
        id: &str,
        client: Client,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.owns_relay(id, &client, cx) {
            return;
        }
        let restoring = self.machines.reconnect.take(id);
        let opening = self.machines.take(id).unwrap_or_else(|| Opening {
            device: id.to_owned(),
            target: if restoring {
                OpenTarget::Restore
            } else {
                OpenTarget::Show(RemoteDestination::Machine)
            },
        });
        if let Some(index) = self.desks.iter().position(|server| {
            server.device.as_deref() == Some(id)
                && server.desk.read(cx).connected_client().connection_id() == client.connection_id()
        }) {
            let OpenTarget::Show(destination) = opening.target else {
                self.configure_machines(w, cx);
                return;
            };
            self.select(Some(index), w, cx);
            self.desks[index]
                .desk
                .update(cx, |desk, cx| desk.open_destination(destination, w, cx));
            return;
        }
        if !matches!(opening.target, OpenTarget::Show(_)) {
            self.verify_background(opening, client, w, cx);
            return;
        }
        let connection = client.connection_id();
        self.start_connection(
            async move { Ok(client) },
            Some((opening, connection)),
            Persistence::Temporary,
            w,
            cx,
        );
    }

    pub(super) fn remote_disconnected(&mut self, id: &str, w: &mut Window, cx: &mut Context<Self>) {
        if !self.relay_interrupted(id, cx) {
            return;
        }
        let background = self.machines.reconnect.verifying.remove(id);
        if self.machines.reconnect.dialing.remove(id) {
            self.retry_reconnect(id, cx);
        }
        let opening = self.machines.take(id);
        let message = "Couldn’t connect to this machine. Review its status and try again.";
        if let Some(source) = background
            .and_then(|check| check.source)
            .or_else(|| opening.as_ref().and_then(|o| o.target.source()))
        {
            self.draft_connection_error(source, id, message, cx);
        } else if opening.is_some() {
            self.warning = Some(message.into());
        }
        let interrupted = self.machines.recovery.selected_device(id);
        self.drop_relays(Some(id), w, cx);
        if interrupted {
            self.recovery_focus.focus(w, cx);
        }
        self.reconnect_available(cx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_loopback_connections_can_manage_only_their_own_machine() {
        let local = Client::new("http://127.0.0.1:3333", None).unwrap();
        let other = Client::new("http://127.0.0.1:4444", None).unwrap();
        let remote = Client::remote("http://127.0.0.1:5555", "test".into()).unwrap();
        let routes = Routes {
            peers: vec![
                ("dev".into(), local.clone()),
                ("approved".into(), remote.clone()),
            ],
            ..Default::default()
        };
        assert_eq!(routes.settings_peers("approved", &remote).len(), 2);
        assert!(routes.settings_peers("other", &remote).is_empty());
        let peers = routes.settings_peers("dev", &other);
        assert_eq!(peers.len(), 1);
        assert_eq!(peers[0].1.connection_id(), other.connection_id());
        let direct = Client::new("https://example.test", None).unwrap();
        assert!(routes.settings_peers("approved", &direct).is_empty());
    }

    #[test]
    fn a_guest_resource_requires_two_distinct_unambiguous_approved_connections() {
        let host = Client::new("http://127.0.0.1:3333", None).unwrap();
        let other = Client::new("http://127.0.0.1:4444", None).unwrap();
        let replaced = Client::new("http://127.0.0.1:3333", None).unwrap();
        let mut routes = Routes::default();
        assert!(routes.resource_client("dev", &host, Some("peer")).is_none());
        assert_eq!(
            routes
                .resource_client("dev", &host, None)
                .unwrap()
                .connection_id(),
            host.connection_id()
        );
        routes.peers.push(("peer".into(), other.clone()));
        assert!(routes.resource_client("dev", &host, Some("peer")).is_none());
        routes.peers.push(("dev".into(), host.clone()));
        assert!(
            routes
                .resource_client("dev", &replaced, Some("peer"))
                .is_none()
        );
        assert_eq!(
            routes
                .resource_client("dev", &host, Some("peer"))
                .unwrap()
                .connection_id(),
            other.connection_id()
        );
        routes.peers.push(("PEER".into(), replaced));
        assert!(routes.resource_client("dev", &host, Some("peer")).is_none());
        assert!(routes.resource_client("dev", &host, Some("PEER")).is_none());
        routes.peers.push(("alias".into(), host.clone()));
        assert!(
            routes
                .resource_client("dev", &host, Some("alias"))
                .is_none()
        );
    }

    #[test]
    fn unrelated_disconnect_or_registration_does_not_consume_a_destination() {
        let mut machines = Machines {
            opening: Some(Opening {
                device: "new".into(),
                target: OpenTarget::Show(RemoteDestination::Workspace {
                    sandbox_id: "sandbox".into(),
                    workspace_id: "w".into(),
                }),
            }),
            ..Default::default()
        };
        assert!(machines.take("other").is_none());
        let open = machines.take("new").unwrap();
        let OpenTarget::Show(destination) = open.target else {
            panic!("missing destination")
        };
        assert_eq!(sandbox_id(&destination), Some("sandbox"));
        assert!(machines.take("new").is_none());
    }

    #[test]
    fn ordinary_devices_and_ephemeral_desktops_have_separate_destinations() {
        assert!(sandbox_id(&RemoteDestination::Desktop).is_none());
        assert!(sandbox_id(&RemoteDestination::Machine).is_none());
        assert_eq!(
            sandbox_id(&RemoteDestination::SandboxDesktop {
                sandbox_id: "box".into()
            }),
            Some("box")
        );
        assert_eq!(
            sandbox_id(&RemoteDestination::Project {
                sandbox_id: "dev".into(),
                project_id: "p".into()
            }),
            Some("dev")
        );
    }
}
