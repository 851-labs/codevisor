use super::{AccountPane, Shell, remember::Persistence};
use desktop_account::AccountEvent;
use gpui::{Context, Focusable, Window, prelude::*};

pub(crate) struct CloudAccess {
    pub settings: desktop_settings::CloudSession,
    pub machines: desktop_machines::CloudSession,
}

impl CloudAccess {
    fn new(origin: &str, token: &str) -> anyhow::Result<Self> {
        Ok(Self {
            settings: desktop_settings::CloudSession::new(origin, token)?,
            machines: desktop_machines::CloudSession::new(origin, token)?,
        })
    }
}

impl Shell {
    pub(super) fn cloud_origin() -> Option<String> {
        match std::env::var("CODEVISOR_DESKTOP_CLOUD") {
            Ok(origin) => desktop_account::canonical_origin(&origin),
            Err(_) if cfg!(debug_assertions) => None,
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
            account.update(cx, |view, cx| {
                if desktop_account::persistent_origin(&origin) {
                    let vault = self.profile.read(cx).credentials.clone();
                    view.set_device_loader(move || vault.device(&origin));
                }
                let scheme = std::env::var("CODEVISOR_DESKTOP_CALLBACK")
                    .ok()
                    .filter(|s| s.starts_with("codevisor-dev-"))
                    .unwrap_or_default();
                if !view.set_callback_scheme(&scheme) {
                    view.set_callback_scheme("codevisor-dev-d45f39c0ae");
                }
            });
            cx.subscribe_in(&account, window, |this, _, event, w, cx| {
                this.account_event(event, w, cx)
            })
            .detach();
            self.account = Some(account);
        }
    }

    pub(super) fn account_visibility(&mut self, visible: bool, cx: &mut Context<Self>) {
        if self.showing_account == visible {
            return;
        }
        self.showing_account = visible;
        if let Some(index) = self.current {
            self.desks[index]
                .desk
                .update(cx, |desk, cx| desk.set_account_visible(visible, cx));
        }
    }

    pub(super) fn show_account(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.prepare_account(window, cx);
        if let Some(account) = self.account.clone() {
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
        if let Some(index) = self.current {
            self.desks[index]
                .desk
                .update(cx, |view, cx| view.restore_focus(w, cx));
        } else {
            self.address.update(cx, |field, cx| field.focus(w, cx));
        }
        cx.notify();
    }

    fn account_event(&mut self, event: &AccountEvent, w: &mut Window, cx: &mut Context<Self>) {
        match event {
            AccountEvent::Close => self.close_account(w, cx),
            AccountEvent::SignedIn { origin, token } => {
                if let Ok(access) = CloudAccess::new(origin, token) {
                    self.remember_cloud(origin, token, cx);
                    self.update_cloud(Some(access), cx);
                }
            }
            AccountEvent::SignedOut => {
                self.forget_cloud(cx);
                self.drop_relays(None, w, cx);
                self.update_cloud(None, cx);
            }
            AccountEvent::ConnectRemote { machine_id, client } => {
                if self.cloud.is_some() && client.is_relayed() {
                    self.account_visibility(false, cx);
                    let client = client.clone();
                    self.start_connection(
                        async move { Ok(client) },
                        Some(machine_id.clone()),
                        Persistence::Temporary,
                        w,
                        cx,
                    );
                }
            }
            AccountEvent::DisconnectRemote(device) => self.drop_relays(Some(device), w, cx),
        }
        cx.notify();
    }

    fn update_cloud(&mut self, access: Option<CloudAccess>, cx: &mut Context<Self>) {
        self.cloud = access;
        for server in &self.desks {
            server
                .desk
                .update(cx, |desk, cx| desk.set_cloud(self.cloud.as_ref(), cx));
        }
    }
}
