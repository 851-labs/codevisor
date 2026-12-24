mod preparation;
use super::remember::Persistence;
use super::*;

pub(super) struct ConnectionAttempt {
    device: Option<String>,
    _task: Task<()>,
    _progress: Task<()>,
    wake: std::sync::Arc<tokio::sync::Notify>,
}

impl ConnectionAttempt {
    pub(super) fn retry(&self) {
        self.wake.notify_one();
    }
}

pub(super) struct Server {
    pub origin: Option<String>,
    pub title: String,
    pub desk: Entity<Desk>,
    pub(super) device: Option<String>,
}

pub(super) async fn identify(
    client: Client,
    expected_device: Option<&str>,
) -> anyhow::Result<(Client, Machine)> {
    let machine = client.identify(expected_device).await?;
    Ok((client, machine))
}

fn matches_relay(device: Option<&str>, disconnect: Option<&str>) -> bool {
    device.is_some_and(|device| disconnect.is_none_or(|id| id == device))
}

impl Shell {
    pub(super) fn connect(
        &mut self,
        address: String,
        token: Option<String>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.start_connection(
            async move { Client::new(&address, token) },
            None,
            Persistence::Temporary,
            w,
            cx,
        );
    }

    pub(super) fn start_connection(
        &mut self,
        client: impl Future<Output = anyhow::Result<Client>> + Send + 'static,
        relay: Option<(machines::Opening, desktop_core::ConnectionId)>,
        persistence: Persistence,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.select(None, w, cx);
        self.error = None;
        self.connecting_setup(w, cx);
        let device = relay.as_ref().map(|(opening, _)| opening.device.clone());
        let expected_device = device.clone();
        let wake = std::sync::Arc::new(tokio::sync::Notify::new());
        let retry = wake.clone();
        let (send, mut progress) = tokio::sync::watch::channel(None);
        let observer = cx.spawn_in(w, async move |weak, cx| {
            while progress.changed().await.is_ok() {
                let Some(phase) = progress.borrow_and_update().clone() else {
                    continue;
                };
                let _ = cx.update(|w, cx| {
                    let _ = weak.update(cx, |shell, cx| {
                        if shell.connecting.is_some() {
                            shell.preparing_server(phase, w, cx);
                        }
                    });
                });
            }
        });
        let task = run_in(
            w,
            cx,
            async move {
                let client = client.await?;
                preparation::prepare(client, expected_device, send, retry).await
            },
            move |this, result, window, cx| {
                this.connecting = None;
                match result {
                    Ok((client, machine)) => {
                        if let Err(error) = this.save_connection(persistence, &client, &machine, cx)
                        {
                            this.connection_failed(error.to_string(), window, cx);
                            return;
                        }
                        this.connected(
                            client,
                            machine,
                            relay.map(|(opening, _)| opening),
                            window,
                            cx,
                        );
                    }
                    Err(e) => {
                        if let Some((opening, connection)) = relay
                            && desktop_core::sync::is_identity_mismatch(&e)
                        {
                            this.reject_relay_identity(&opening.device, connection, cx);
                        }
                        this.connection_failed(format!("{e:#}"), window, cx);
                    }
                }
            },
        );
        self.connecting = Some(ConnectionAttempt {
            device,
            _task: task,
            _progress: observer,
            wake,
        });
        cx.notify();
    }

    pub(super) fn connected(
        &mut self,
        client: Client,
        machine: Machine,
        opening: Option<machines::Opening>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(request) = &opening {
            let owned = self.owns_relay(&request.device, &client, cx);
            let conflict = self.desks.iter().any(|entry| {
                entry.device.as_ref() != Some(&request.device)
                    && entry
                        .desk
                        .read(cx)
                        .machine_id()
                        .eq_ignore_ascii_case(&machine.id)
            });
            if owned && conflict {
                self.reject_relay_identity(&request.device, client.connection_id(), cx);
            }
            if !owned || conflict {
                let message = "This machine’s identity changed. Refresh Machines to verify it.";
                match request.target {
                    machines::OpenTarget::Show(_) => self.connection_failed(message.into(), w, cx),
                    machines::OpenTarget::Draft(source) => {
                        self.draft_connection_error(source, &request.device, message, cx);
                    }
                    machines::OpenTarget::Restore => {}
                }
                return;
            }
        }
        use crate::profile::sidebar::Route;
        let route = if let Some(request) = &opening {
            let Some(account) = self
                .account
                .as_ref()
                .and_then(|view| view.read(cx).selection_scope())
            else {
                return;
            };
            Route::Relay {
                account,
                device: request.device.clone(),
            }
        } else if !client.is_remote()
            && std::env::var("CODEVISOR_DESKTOP_DEVELOPMENT_ORIGIN").as_deref()
                == Ok(client.base_url())
        {
            Route::Development
        } else {
            Route::Direct(client.base_url().to_owned())
        };
        let background = opening
            .as_ref()
            .is_some_and(|opening| !matches!(opening.target, machines::OpenTarget::Show(_)));
        let mut resume = false;
        if let Some(request) = &opening {
            let owner =
                crate::profile::sidebar::Owner::for_connection(&machine, &client, route.clone());
            match self.machines.arrival(&owner, !background) {
                machines::Arrival::Reject => {
                    self.reject_relay_identity(&request.device, client.connection_id(), cx);
                    let message =
                        "The server identity changed. Reconnect explicitly to verify this machine.";
                    if let machines::OpenTarget::Draft(source) = request.target {
                        self.draft_connection_error(source, &request.device, message, cx);
                    }
                    self.warning = Some(message.into());
                    cx.notify();
                    return;
                }
                machines::Arrival::Resume => {
                    resume = self.current.is_none()
                        && self.can_return_to_machine()
                        && matches!(request.target, machines::OpenTarget::Restore);
                }
                machines::Arrival::Background => {}
            }
        }
        if !background {
            self.token
                .update(cx, |input, cx| input.set_value("", w, cx));
            self.remember = false;
        }
        if !client.is_relayed() {
            self.profile.update(cx, |profile, _| {
                if route == Route::Development {
                    crate::profile::sidebar::Owner::new(&machine, route.clone())
                        .adopt_legacy(&mut profile.preferences);
                }
                profile.preferences.last_server = Some(client.base_url().to_owned());
                profile.save();
            });
        }
        let origin = (!client.is_relayed()).then(|| client.base_url().to_owned());
        let title = machine.name.clone();
        let device = opening.as_ref().map(|opening| opening.device.clone());
        let replaced = self
            .desks
            .iter()
            .filter(|entry| {
                entry.desk.read(cx).machine_id() == machine.id
                    || device.is_some() && device == entry.device
            })
            .map(|entry| entry.desk.entity_id())
            .collect::<Vec<_>>();
        let reselect = self
            .current
            .is_some_and(|i| replaced.contains(&self.desks[i].desk.entity_id()));
        if !replaced.is_empty() {
            self.disconnect_matching(|server| replaced.contains(&server.desk.entity_id()), w, cx);
        }
        let desk = cx.new(|cx| {
            Desk::new(
                crate::desk::Connection {
                    client,
                    machine,
                    route,
                },
                self.profile.clone(),
                self.notifications.clone(),
                #[cfg(feature = "voice")]
                self.calls.clone(),
                w,
                cx,
            )
        });
        desk.update(cx, |view, cx| {
            view.history = self.history.clone();
            view.set_cloud(self.cloud.as_ref(), cx);
        });
        cx.observe_in(&desk, w, |this, desk, w, cx| {
            if this.current.is_some_and(|i| this.desks[i].desk == desk) {
                this.restore_selection(w, cx);
            }
        })
        .detach();
        cx.subscribe_in(&desk, w, |this, desk, event: &DeskEvent, w, cx| {
            if matches!(event, DeskEvent::IdentityMismatch) {
                this.identity_mismatch(desk, w, cx);
                return;
            }
            if matches!(event, DeskEvent::SandboxProfilesChanged) {
                if this.desks.iter().any(|server| &server.desk == desk) {
                    if desk.read(cx).can_connect_draft() {
                        this.machines_changed(w, cx);
                    } else {
                        desk.update(cx, |desk, cx| desk.refresh_machine_settings(cx));
                    }
                }
                return;
            }
            if matches!(event, DeskEvent::Reconnected) {
                this.network_changed(cx);
            }
            if !this
                .current
                .is_some_and(|index| &this.desks[index].desk == desk)
            {
                return;
            }
            match event {
                DeskEvent::Peer(target) => {
                    let peer = this.desks.iter().position(|entry| {
                        &entry.desk != desk
                            && desk
                                .read(cx)
                                .recognizes_peer(target.connection, &entry.desk, cx)
                            && target.action.available(entry.desk.read(cx))
                    });
                    if let Some(index) = peer {
                        if target.action.activates() {
                            this.history.switching(true);
                            this.select(Some(index), w, cx);
                            this.history.switching(false);
                        }
                        this.desks[index]
                            .desk
                            .update(cx, |peer, cx| peer.open_from_peer(&target.action, w, cx));
                    }
                }
                DeskEvent::Settings(request) => this.open_settings(request.clone(), w, cx),
                DeskEvent::LaunchConnection { device, sandbox } => {
                    let source = desk.read(cx).connected_client().connection_id();
                    this.connect_draft(source, device, sandbox.as_deref(), w, cx);
                }
                DeskEvent::BotGuest {
                    device,
                    sandbox,
                    refresh,
                } => {
                    if desk.read(cx).can_connect_draft() {
                        this.connect_bot_guest(device, sandbox, *refresh, cx);
                    }
                }
                DeskEvent::IdentityMismatch | DeskEvent::SandboxProfilesChanged => return,
                DeskEvent::Reconnected | DeskEvent::SetupChanged => this.setup_changed(w, cx),
                DeskEvent::Account => this.show_account(w, cx),
                DeskEvent::FeaturesChanged => this.sync_agent_access(cx),
                DeskEvent::ToggleDebug => this.toggle_metrics(w, cx),
                DeskEvent::CloseWindow => this.close_main(w, cx),
                DeskEvent::OtherServer => this.show_connections(w, cx),
            }
            cx.notify();
        })
        .detach();
        self.desks.push(Server {
            origin,
            title,
            desk,
            device,
        });
        self.configure_machines(w, cx);
        if background && !reselect && !resume {
            cx.notify();
            return;
        }
        if opening.is_none() || background {
            self.desks
                .last()
                .unwrap()
                .desk
                .update(cx, |desk, cx| desk.begin_selection(w, cx));
        }
        self.select(Some(self.desks.len() - 1), w, cx);
        if let Some(machines::OpenTarget::Show(destination)) = opening.map(|o| o.target) {
            self.desks
                .last()
                .unwrap()
                .desk
                .update(cx, |desk, cx| desk.open_destination(destination, w, cx));
        }
        self.check_first_run(w, cx);
    }

    pub(super) fn open_session(
        &mut self,
        machine: &str,
        session: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(index) = self.desks.iter().position(|entry| {
            entry
                .desk
                .read(cx)
                .machine_id()
                .eq_ignore_ascii_case(machine)
        }) else {
            return false;
        };
        self.select(Some(index), w, cx);
        self.desks[index]
            .desk
            .update(cx, |desk, cx| desk.pick_session(session, w, cx));
        true
    }

    pub(super) fn show_connections(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.select(None, w, cx);
        self.token
            .update(cx, |input, cx| input.set_value("", w, cx));
        self.address.update(cx, |input, cx| {
            input.set_value("", w, cx);
            input.focus(w, cx)
        });
    }

    pub(super) fn select(&mut self, index: Option<usize>, w: &mut Window, cx: &mut Context<Self>) {
        self.machines.cancel_return();
        self.connecting = None;
        self.leave_setup(cx);
        self.account_visibility(false, cx);
        self.error = None;
        if index.is_none() {
            w.set_window_title("Codevisor Rust Alpha");
        }
        if self.current != index {
            if let Some(i) = self.current {
                self.desks[i]
                    .desk
                    .update(cx, |desk, cx| desk.set_visible(false, w, cx));
            }
            self.current = index;
            self.sync_agent_access(cx);
            if let Some(i) = index {
                if let Some(scene) = self.settings() {
                    scene.update(cx, |scene, cx| scene.connected(&self.desks[i].desk, cx));
                }
                self.desks[i].desk.update(cx, |desk, cx| {
                    desk.set_debug_visible(self.metrics.is_some(), cx);
                    desk.set_visible(true, w, cx);
                });
            }
        }
        cx.notify();
    }

    pub(super) fn drop_relays(
        &mut self,
        device: Option<&str>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self
            .connecting
            .as_ref()
            .is_some_and(|pending| matches_relay(pending.device.as_deref(), device))
        {
            self.connecting = None;
            self.connection_failed(
                "The machine disconnected. Review Machines to reconnect.".into(),
                w,
                cx,
            );
        }
        self.disconnect_matching(
            |server| matches_relay(server.device.as_deref(), device),
            w,
            cx,
        );
    }

    fn identity_mismatch(&mut self, desk: &Entity<Desk>, w: &mut Window, cx: &mut Context<Self>) {
        let Some(server) = self.desks.iter().find(|server| &server.desk == desk) else {
            return;
        };
        let origin = server.origin.clone();
        let title = server.title.clone();
        if let Some(device) = server.device.clone() {
            let connection = desk.read(cx).connected_client().connection_id();
            self.reject_relay_identity(&device, connection, cx);
        }
        if let Some(origin) = origin {
            self.profile.update(cx, |profile, _| {
                if profile.preferences.last_server.as_ref() == Some(&origin) {
                    profile.preferences.last_server = None;
                    profile.save();
                }
            });
        }
        self.disconnect_matching(|entry| &entry.desk == desk, w, cx);
        self.warning = Some(format!(
            "{title} changed its server identity. Reconnect to verify the new machine."
        ));
        if self.current.is_none() {
            self.show_connections(w, cx);
        }
        cx.notify();
    }

    fn disconnect_matching(
        &mut self,
        matches: impl Fn(&Server) -> bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let selected = self.current.map(|index| self.desks[index].desk.clone());
        for entry in &self.desks {
            if matches(entry) {
                if let Some(scene) = self.settings() {
                    scene.update(cx, |scene, cx| {
                        scene.disconnected(&entry.desk.downgrade(), cx)
                    });
                }
                let connection = entry.desk.read(cx).connected_client().connection_id();
                desktop_transcript::retire_transcripts(Some(connection), cx);
                desktop_chat::disconnect_outboxes(connection, cx);
                #[cfg(feature = "voice")]
                if self
                    .calls
                    .read(cx)
                    .active()
                    .is_some_and(|call| call.server_id == entry.desk.read(cx).machine_id())
                {
                    self.calls.update(cx, |calls, cx| calls.end(cx));
                }
                entry
                    .desk
                    .update(cx, |desk, cx| desk.set_visible(false, w, cx));
            }
        }
        self.desks.retain(|s| !matches(s));
        self.current =
            selected.and_then(|selected| self.desks.iter().position(|s| s.desk == selected));
        self.configure_machines(w, cx);
        self.sync_agent_access(cx);
        if self.current.is_none() {
            w.set_window_title("Codevisor Rust Alpha");
        }
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn revocation_only_removes_matching_cloud_routes_and_signout_preserves_direct_servers() {
        assert!(matches_relay(Some("one"), Some("one")));
        assert!(!matches_relay(Some("one"), Some("two")));
        assert!(!matches_relay(None, Some("one")));
        assert!(matches_relay(Some("one"), None));
        assert!(!matches_relay(None, None));
    }
}
