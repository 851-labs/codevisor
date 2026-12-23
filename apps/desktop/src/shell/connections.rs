use super::remember::Persistence;
use super::*;
use gpui_component::{WindowExt, notification::Notification};

pub(super) struct ConnectionAttempt {
    device: Option<String>,
    _task: Task<()>,
}

pub(super) struct Server {
    pub origin: Option<String>,
    pub title: String,
    pub desk: Entity<Desk>,
    device: Option<String>,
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
        device: Option<String>,
        persistence: Persistence,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.select(None, w, cx);
        self.error = None;
        let target = device.clone();
        let task = run_in(
            w,
            cx,
            async move {
                let client = client.await?;
                let machine: Machine = client.get("/v1/info").await?;
                anyhow::ensure!(
                    !machine.id.trim().is_empty(),
                    "Server did not supply an identity."
                );
                Ok((client, machine))
            },
            move |this, result, window, cx| {
                this.connecting = None;
                match result {
                    Ok((client, machine)) => {
                        if let Err(error) = this.save_connection(persistence, &client, &machine, cx)
                        {
                            this.error = Some(error.to_string());
                            return;
                        }
                        this.connected(client, machine, target, window, cx);
                    }
                    Err(e) => this.error = Some(format!("{e:#}")),
                }
            },
        );
        self.connecting = Some(ConnectionAttempt {
            device,
            _task: task,
        });
        cx.notify();
    }

    fn connected(
        &mut self,
        client: Client,
        machine: Machine,
        device: Option<String>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.token
            .update(cx, |input, cx| input.set_value("", w, cx));
        self.remember = false;
        if !client.is_relayed() {
            self.profile.update(cx, |profile, _| {
                profile.preferences.last_server = Some(client.base_url().to_owned());
                profile.save();
            });
        }
        let origin = (!client.is_relayed()).then(|| client.base_url().to_owned());
        let title = machine.name.clone();
        self.desks.retain(|entry| {
            entry.desk.read(cx).machine_id() != machine.id
                && (device.is_none() || device != entry.device)
        });
        let desk = cx.new(|cx| {
            Desk::new(
                client,
                machine,
                self.profile.clone(),
                self.notifications.clone(),
                #[cfg(feature = "voice")]
                self.calls.clone(),
                w,
                cx,
            )
        });
        desk.update(cx, |view, cx| view.set_cloud(self.cloud.as_ref(), cx));
        cx.subscribe_in(&desk, w, |this, _, event: &DeskEvent, w, cx| {
            match event {
                DeskEvent::Reset => this.reset(w, cx),
                DeskEvent::Account => this.show_account(w, cx),
                DeskEvent::OtherServer => this.show_connections(w, cx),
                DeskEvent::Connect(url, token) => this.connect(url.clone(), token.clone(), w, cx),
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
        self.configure_bots(cx);
        self.select(Some(self.desks.len() - 1), w, cx);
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

    fn configure_bots(&self, cx: &mut Context<Self>) {
        let weak = cx.weak_entity();
        let mut options =
            desktop_bots::BotEditorOptions::default().on_remote_session(
                move |machine, session, w, cx| {
                    let _ =
                        weak.update(cx, |shell, cx| {
                            if !shell.open_session(machine, session, w, cx) {
                                w.push_notification(Notification::success(
                            "Bot saved. Connect to its machine to open the conversation."
                        ), cx);
                            }
                        });
                },
            );
        for entry in &self.desks {
            let desk = entry.desk.read(cx);
            options = options.with_machine(desk.machine_id(), desk.connected_client());
        }
        for entry in &self.desks {
            entry
                .desk
                .update(cx, |desk, cx| desk.set_bot_options(options.clone(), cx));
        }
    }

    fn reset(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.show_connections(w, cx);
        for server in self.desks.drain(..) {
            server.desk.update(cx, |desk, _| desk.reset_local());
        }
        desktop_chat::clear_retained_drafts(cx);
        cx.set_global(desktop_projects::ProjectPreferences::default());
        let root = self.profile.read(cx).dir.clone();
        let clearing = desktop_browser::BrowserProfile::reset_local(&root, cx);
        let bots = desktop_bots::BotSidebar::reset_local(&root, cx);
        cx.spawn(async move |_, _| {
            if let Err(error) = bots.await {
                eprintln!("Could not clear bot preferences. {error}");
            }
            if let Err(error) = clearing.await {
                eprintln!("Could not clear browser history. {error}");
            }
        })
        .detach();
        self.forget_credentials(cx);
        desktop_ui::run(
            cx,
            async move {
                tokio::task::spawn_blocking(move || desktop_account::clear_machine_trust(&root))
                    .await?
            },
            |this, result, _| {
                if result.is_err() {
                    this.credential_warning =
                        Some("Could not clear this profile's trusted machines.".into());
                }
            },
        )
        .detach();
        self.cloud = None;
        self.showing_account = false;
        #[cfg(feature = "voice")]
        self.calls.update(cx, |calls, cx| calls.end(cx));
        self.profile.update(cx, |p, _| {
            p.drafts.clear();
            p.preferences = Default::default();
            p.save();
        });
        appearance::set("system", cx);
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
        self.connecting = None;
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
            if let Some(i) = index {
                self.desks[i]
                    .desk
                    .update(cx, |desk, cx| desk.set_visible(true, w, cx));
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
        }
        let selected = self.current.map(|index| self.desks[index].desk.clone());
        for entry in &self.desks {
            if matches_relay(entry.device.as_deref(), device) {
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
        self.desks
            .retain(|s| !matches_relay(s.device.as_deref(), device));
        self.configure_bots(cx);
        self.current =
            selected.and_then(|selected| self.desks.iter().position(|s| s.desk == selected));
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
