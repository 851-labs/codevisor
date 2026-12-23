use super::{Desk, DeskEvent};
use crate::{appearance, overlay::Overlay};
use desktop_machines::{MachineEvent, MachinesPane};
use desktop_settings::{SettingsEvent, SettingsPane};
use desktop_terminal::TerminalPane;
use gpui::{Context, Focusable, Window, prelude::*};

impl Desk {
    pub fn set_cloud(
        &mut self,
        access: Option<&crate::shell::CloudAccess>,
        cx: &mut Context<Self>,
    ) {
        self.cloud = access.map(|s| s.machines.clone());
        self.account_session = access.map(|s| s.settings.clone());
        if let Some(view) = self.machines_view.as_ref().and_then(|weak| weak.upgrade()) {
            view.update(cx, |v, cx| v.set_cloud_session(self.cloud.clone(), cx));
        }
        if let Some(view) = &self.settings_view {
            view.update(cx, |v, cx| {
                v.set_cloud_session(self.account_session.clone(), cx)
            });
        }
        cx.notify();
    }

    pub fn restore_focus(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(view) = &self.settings_view {
            view.read(cx).focus_handle(cx).focus(window, cx);
        } else {
            self.focus_current(window, cx);
        }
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
                SettingsEvent::Account => cx.emit(DeskEvent::Account),
                SettingsEvent::Close => this.dismiss(w, cx),
                SettingsEvent::Changed | SettingsEvent::Theme(_) => {
                    let preferences = view.read(cx).preferences().clone();
                    if let SettingsEvent::Theme(theme) = e {
                        appearance::set(theme, cx);
                    }
                    let was_enabled = this.profile.read(cx).preferences.settings.system_notifications_enabled;
                    if !was_enabled && preferences.system_notifications_enabled {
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
        self.machines_view = Some(view.downgrade());
        self.overlay = Some(Overlay::new(view, 880., 650.));
        cx.notify();
    }
}
