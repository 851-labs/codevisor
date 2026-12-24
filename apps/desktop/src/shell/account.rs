use super::{AccountPane, Shell};
use desktop_account::AccountEvent;
use gpui::{Context, Focusable, Window, prelude::*};

pub(crate) struct CloudAccess {
    identity: desktop_account::SessionIdentity,
    pub settings: desktop_settings::CloudSession,
    pub machines: desktop_machines::CloudSession,
}

impl CloudAccess {
    fn new(account: &AccountPane, origin: &str, token: &str) -> anyhow::Result<Self> {
        let identity = account
            .session_identity(origin, token)
            .ok_or_else(|| anyhow::anyhow!("Cloud sign-in changed."))?;
        Ok(Self {
            identity,
            settings: desktop_settings::CloudSession::new(origin, token)?,
            machines: desktop_machines::CloudSession::new(origin, token)?,
        })
    }
}

fn development_cloud(origin: &str, from_runner: Option<&str>) -> bool {
    Some(origin) == from_runner
        && origin.starts_with("http://")
        && desktop_account::canonical_origin(origin).as_deref() == Some(origin)
}

impl Shell {
    pub(super) fn cloud_origin() -> Option<String> {
        match std::env::var("CODEVISOR_DESKTOP_CLOUD") {
            Ok(origin) => desktop_account::canonical_origin(&origin),
            Err(_)
                if cfg!(debug_assertions)
                    || std::env::var_os("CODEVISOR_DESKTOP_WORKTREE").is_some()
                    || std::env::var_os("CODEVISOR_DESKTOP_REPO").is_some() =>
            {
                None
            }
            Err(_) => Some("https://cloud.codevisor.dev".into()),
        }
    }

    pub(super) fn prepare_account(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.account.is_none() {
            let Some(origin) = Self::cloud_origin() else {
                self.select(None, window, cx);
                self.error = Some(
                    "Set CODEVISOR_DESKTOP_CLOUD to a development Cloud server to sign in.".into(),
                );
                cx.notify();
                return;
            };
            let account = cx.new(|cx| AccountPane::new(origin.clone(), window, cx));
            let development = std::env::var("CODEVISOR_DESKTOP_DEVELOPMENT_CLOUD").ok();
            let local = self
                .dev_client(cx)
                .filter(|_| development_cloud(&origin, development.as_deref()));
            #[cfg(feature = "relay")]
            let direct = self.profile.read(cx).preferences.direct_paths;
            account.update(cx, |view, cx| {
                #[cfg(feature = "relay")]
                view.set_direct_paths_allowed(direct, cx);
                if let Some(client) = local {
                    view.set_local_client(client);
                }
                if desktop_account::persistent_origin(&origin) {
                    let vault = self.profile.update(cx, |profile, _| {
                        if profile.preferences.device_origins.insert(origin.clone()) {
                            profile.save();
                        }
                        profile.credentials.clone()
                    });
                    view.set_device_loader(move || vault.device(&origin));
                }
                if let Some(scheme) = desktop_ui::browser_sign_in::scheme(cx) {
                    view.set_callback_scheme(&scheme);
                }
            });
            cx.observe_in(&account, window, |shell, account, w, cx| {
                if shell.account.as_ref() == Some(&account) {
                    shell.machine_access(account.read(cx).machine_access(), w, cx);
                    shell.reconcile_recovery(cx);
                    shell.reconnect_available(cx);
                    if shell.current.is_none() {
                        cx.notify();
                    }
                    shell.restore_selection(w, cx);
                }
            })
            .detach();
            cx.subscribe_in(&account, window, |this, account, event, w, cx| {
                if this.account.as_ref() == Some(account) {
                    this.account_event(event, w, cx);
                }
            })
            .detach();
            self.account = Some(account);
            self.sync_agent_access(cx);
        }
    }

    pub(super) fn sync_agent_access(&self, cx: &mut Context<Self>) {
        if let Some(account) = &self.account {
            let enabled = self
                .current
                .and_then(|index| self.desks.get(index))
                .is_some_and(|server| server.desk.read(cx).connected_agents(cx));
            account.update(cx, |account, cx| {
                account.set_connected_agents_enabled(enabled, cx)
            });
        }
    }

    pub(super) fn account_visibility(&mut self, visible: bool, cx: &mut Context<Self>) {
        if self.showing_account == visible {
            return;
        }
        self.showing_account = visible;
        self.update_cover(cx);
    }

    pub(super) fn show_account(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.prepare_account(window, cx);
        if let Some(account) = self.account.clone() {
            self.machines.cancel_return();
            self.account_visibility(true, cx);
            account.read(cx).focus_handle(cx).focus(window, cx);
            cx.notify();
        }
    }

    pub(super) fn receive_callback(
        &mut self,
        url: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if self.resetting {
            return false;
        }
        if let Some(scheme) = desktop_ui::browser_sign_in::scheme(cx)
            && let Some(destination) = url
                .strip_prefix(&scheme)
                .and_then(|tail| tail.strip_prefix("://"))
        {
            if matches!(destination, "signed-in" | "signed-in/") {
                if let Some(index) = self.current {
                    self.desks[index].desk.read(cx).refresh();
                    return true;
                }
                return false;
            }
            if destination.starts_with("plugin-oauth") {
                if let Some(scene) = self.settings()
                    && let Some(view) = scene.read(cx).view().cloned()
                    && view.update(cx, |pane, cx| pane.handle_plugin_callback(url, cx))
                {
                    scene.update(cx, |scene, cx| scene.activate(cx));
                    return true;
                }
                return false;
            }
        } else if !url.starts_with("https://") && !url.starts_with("http://") {
            return false;
        }
        let consumed = self
            .account
            .as_ref()
            .is_some_and(|view| view.update(cx, |v, cx| v.handle_url(url, cx)));
        if consumed {
            self.show_account(window, cx);
        }
        consumed
    }

    pub(super) fn close_account(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.account_visibility(false, cx);
        self.restore_focus(w, cx);
    }

    pub(super) fn restore_focus(&self, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(pane) = &self.guide.pane {
            pane.read(cx).focus_handle(cx).focus(w, cx);
        } else if let Some(index) = self.current {
            self.desks[index]
                .desk
                .update(cx, |view, cx| view.restore_focus(w, cx));
        } else {
            self.address.update(cx, |field, cx| field.focus(w, cx));
        }
        cx.notify();
    }

    pub(super) fn session_expired(
        &self,
        expiry: &desktop_settings::CloudSessionExpired,
        cx: &mut Context<Self>,
    ) {
        if let (Some(access), Some(account)) = (&self.cloud, &self.account)
            && expiry.matches(&access.settings)
        {
            account.update(cx, |pane, cx| pane.expire_session(&access.identity, cx));
        }
    }

    fn account_event(&mut self, event: &AccountEvent, w: &mut Window, cx: &mut Context<Self>) {
        match event {
            AccountEvent::Close => self.close_account(w, cx),
            AccountEvent::SignedIn { origin, token } | AccountEvent::Restored { origin, token } => {
                if let Some(account) = &self.account
                    && let Ok(access) = CloudAccess::new(account.read(cx), origin, token)
                {
                    if matches!(event, AccountEvent::SignedIn { .. }) {
                        self.remember_cloud(origin, token, cx);
                    }
                    self.update_cloud(Some(access), w, cx);
                }
            }
            AccountEvent::SignedOut => {
                desktop_transcript::clear_transcript_previews(cx);
                desktop_chat::model_picker::Catalog::expire(None, cx);
                self.profile.update(cx, |profile, _| {
                    profile.preferences.sidebar.signed_out();
                    profile.save();
                });
                if let Some(index) = self.current {
                    self.desks[index]
                        .desk
                        .update(cx, |desk, _| desk.cancel_selection());
                }

                self.machines = Default::default();
                self.forget_cloud(cx);
                self.drop_relays(None, w, cx);
                self.update_cloud(None, w, cx);
            }
            AccountEvent::ConnectRemote { machine_id, client } => {
                self.remote_connected(machine_id, client.clone(), w, cx)
            }
            AccountEvent::DisconnectRemote(device) => self.remote_disconnected(device, w, cx),
            AccountEvent::SandboxInterrupted(lost) => self.sandbox_interrupted(lost, w, cx),
        }
        cx.notify();
    }

    fn update_cloud(
        &mut self,
        access: Option<CloudAccess>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        desktop_settings::SettingsPane::sync_plugin_consent(
            access.as_ref().map(|access| &access.settings),
            cx,
        );
        self.machines.cancel_runner_return();
        self.cloud = access;
        if let Some(scene) = self.settings() {
            scene.update(cx, |scene, cx| {
                scene.set_cloud(self.cloud.as_ref().map(|cloud| cloud.settings.clone()), cx)
            });
        }
        for server in &self.desks {
            server
                .desk
                .update(cx, |desk, cx| desk.set_cloud(self.cloud.as_ref(), cx));
        }
        self.configure_machines(w, cx);
        self.reconnect_available(cx);
        if self.showing_account
            && self.cloud.is_some()
            && let Some(server) = self.current.and_then(|index| self.desks.get(index))
            && server
                .desk
                .update(cx, |desk, cx| desk.resume_plugin_sign_in(w, cx))
        {
            self.close_account(w, cx);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::development_cloud;

    #[test]
    fn automatic_server_registration_is_scoped_to_the_worktree_cloud() {
        let dev = "http://127.0.0.1:14000";
        assert!(development_cloud(dev, Some(dev)));
        assert!(!development_cloud(dev, None));
        assert!(!development_cloud("http://localhost:14000", Some(dev)));
        assert!(!development_cloud("http://127.0.0.1:14001", Some(dev)));
        for origin in [
            "https://cloud.codevisor.dev",
            "http://example.org",
            "http://127.0.0.1/other",
        ] {
            assert!(!development_cloud(origin, Some(origin)));
        }
    }
}
