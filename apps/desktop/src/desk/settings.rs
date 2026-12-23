use super::{Desk, DeskEvent};
use crate::{appearance, overlay::Overlay};
use desktop_machines::{MachineEvent, MachinesPane};
use desktop_settings::{SettingsEvent, SettingsPane};
use desktop_terminal::TerminalPane;
use gpui::{Context, Focusable, Window, prelude::*};

impl Desk {
    pub fn handle_callback(&self, url: &str, cx: &mut Context<Self>) -> bool {
        self.account
            .as_ref()
            .is_some_and(|view| view.update(cx, |v, cx| v.handle_url(url, cx)))
    }

    pub(super) fn settings(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(view) = &self.settings_view {
            view.update(cx, |v, cx| {
                v.set_cloud_session(self.account_session.clone(), cx)
            });
            self.overlay = Some(Overlay::new(view.clone(), 880., 650.));
            cx.notify();
            return;
        }
        let view = cx.new(|cx| SettingsPane::new(self.client.clone(), w, cx));
        let preferences = self.profile.read(cx).preferences.settings.clone();
        view.update(cx, |v, cx| {
            v.set_preferences(preferences, cx);
            v.set_cloud_session(self.account_session.clone(), cx);
        });
        cx.subscribe_in(&view, w, |this, view, e: &SettingsEvent, w, cx| {
            match e {
                SettingsEvent::Account=>this.account(w,cx),
                SettingsEvent::Close => this.dismiss(w, cx),
                SettingsEvent::Changed | SettingsEvent::Theme(_) => {
                    let preferences = view.read(cx).preferences().clone();
                    if let SettingsEvent::Theme(theme) = e {
                        appearance::set(theme, cx);
                    }
                    if !this.profile.read(cx).preferences.settings.system_notifications_enabled && preferences.system_notifications_enabled{
                        this.notifications.prepare_authorization_if_needed(&preferences);
                    }
                    this.profile.update(cx, |profile, _| {
                        profile.preferences.settings = preferences;
                        profile.save();
                    });
                }
                SettingsEvent::Machines | SettingsEvent::Sandboxes => {
                    this.machines(matches!(e, SettingsEvent::Sandboxes), w, cx)
                }
                SettingsEvent::Terminal(key) => {
                    let term = cx.new(|cx| {
                        TerminalPane::new(this.client.clone(), key.clone(), String::new(), w, cx)
                    });
                    term.update(cx, |v, cx| v.focus(w, cx));
                    this.overlay = Some(Overlay::new(term, 760., 480.));
                }
                SettingsEvent::DeleteAppData => {
                    this.dismiss(w, cx);
                    cx.emit(DeskEvent::Reset);
                }
                SettingsEvent::TestNotification => {
                    this.dismiss(w, cx);
                    let manager = this.notifications.clone();
                    let preferences = this.profile.read(cx).preferences.settings.clone();
                    desktop_ui::run(
                        cx,
                        async move {
                            let kind = super::ChatAttentionKind::Finished;
                            Ok(manager.send_test_notification(kind, &preferences).await)
                        },
                        |this, result, cx| {
                            if !matches!(result, Ok(true)) {
                                this.notice = Some(
                                    "Unable to send the test notification. Check system notification permissions.".into()
                                );
                                cx.notify();
                            }
                        },
                    ).detach();
                }
            }
            cx.notify();
        })
        .detach();
        self.settings_view = Some(view.clone());
        self.overlay = Some(Overlay::new(view, 880., 650.));
        cx.notify();
    }

    pub(super) fn account(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        use desktop_account::{AccountEvent, AccountPane};
        if self.account.is_none() {
            let origin = std::env::var("CODEVISOR_DESKTOP_CLOUD").unwrap_or_else(|_| {
                if cfg!(debug_assertions) {
                    String::new()
                } else {
                    "https://cloud.codevisor.dev".into()
                }
            });
            if origin.is_empty() {
                self.dismiss(w, cx);
                self.notice = Some(
                    "Set CODEVISOR_DESKTOP_CLOUD to the development Cloud server to sign in."
                        .into(),
                );
                return;
            }
            let view = cx.new(|cx| AccountPane::new(origin, w, cx));
            view.update(cx, |v, _| {
                let scheme = std::env::var("CODEVISOR_DESKTOP_CALLBACK")
                    .ok()
                    .filter(|s| s.starts_with("codevisor-dev-"))
                    .unwrap_or_default();
                if !v.set_callback_scheme(&scheme) {
                    v.set_callback_scheme("codevisor-dev-d45f39c0ae");
                }
            });
            cx.subscribe_in(&view, w, |this, _, event: &AccountEvent, w, cx| {
                match event {
                    AccountEvent::Close if this.settings_view.is_some() => this.settings(w, cx),
                    AccountEvent::Close => this.dismiss(w, cx),
                    AccountEvent::SignedOut => {
                        this.cloud = None;
                        this.account_session = None;
                    }
                    AccountEvent::SignedIn { origin, token } => {
                        this.account_session =
                            desktop_settings::CloudSession::new(origin, token).ok();
                        match desktop_machines::CloudSession::new(origin, token) {
                            Ok(session) => this.cloud = Some(session),
                            Err(e) => this.notice = Some(e.to_string()),
                        }
                    }
                }
                cx.notify();
            })
            .detach();
            self.account = Some(view);
        }
        if let Some(view) = &self.account {
            view.read(cx).focus_handle(cx).focus(w, cx);
            self.overlay = Some(Overlay::new(view.clone(), 620., 560.));
            cx.notify();
        }
    }
    fn machines(&mut self, sandboxes: bool, w: &mut Window, cx: &mut Context<Self>) {
        let view = cx.new(|cx| MachinesPane::new(self.client.clone(), sandboxes, w, cx));
        if let Some(session) = self.cloud.clone() {
            view.update(cx, |v, cx| v.set_cloud_session(Some(session), cx));
        }
        cx.subscribe_in(
            &view,
            w,
            |this, _, event: &MachineEvent, w, cx| match event {
                MachineEvent::Close => this.settings(w, cx),
                MachineEvent::Changed => this.refresh(),
                MachineEvent::Connect(url, token) => {
                    this.dismiss(w, cx);
                    cx.emit(DeskEvent::Connect(url.clone(), token.clone()));
                }
                MachineEvent::OpenWorkspace(id) => {
                    this.dismiss(w, cx);
                    this.pick_workspace(id, w, cx);
                }
                MachineEvent::Desktop(id) => {
                    this.dismiss(w, cx);
                    #[cfg(feature = "screen")]
                    if id == this.machine_id() && this.workspace().is_some() {
                        this.create(super::workspace::Tab::display(false), None, w, cx);
                        return;
                    }
                    this.notice = Some(format!(
                        "Open a workspace on {id} with screen sharing enabled."
                    ));
                }
            },
        )
        .detach();
        view.read(cx).focus_handle(cx).focus(w, cx);
        self.overlay = Some(Overlay::new(view, 880., 650.));
        cx.notify();
    }
}
