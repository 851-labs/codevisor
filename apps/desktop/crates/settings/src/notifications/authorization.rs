use super::*;
use NotificationAuthorization as Status;

#[derive(Clone, Copy)]
pub(super) enum Delivery {
    Chat,
    System,
}

impl Delivery {
    pub(super) fn action(self, value: bool) -> Action {
        Action::new(move |pane, cx| {
            let enabling = self.set(&mut pane.preferences, value);
            pane.changed(cx);
            if enabling {
                pane.check_permission(Check::Enabling, cx);
            }
        })
    }

    fn set(self, prefs: &mut SettingsPreferences, value: bool) -> bool {
        let target = match self {
            Self::Chat => &mut prefs.notifications_enabled,
            Self::System if prefs.notifications_enabled => &mut prefs.system_notifications_enabled,
            Self::System => return false,
        };
        if *target == value {
            return false;
        }
        *target = value;
        prefs.notifications_enabled && prefs.system_notifications_enabled
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Check {
    Refresh,
    Enabling,
    Request,
}

#[derive(Default)]
pub(super) enum Permission {
    #[default]
    Unknown,
    Checking {
        enabling: bool,
        _task: Task<()>,
    },
    Requesting {
        _task: Task<()>,
    },
    Known(Status),
}

impl SettingsPane {
    pub(crate) fn refresh_notification_authorization(&mut self, cx: &mut Context<Self>) {
        self.check_permission(Check::Refresh, cx);
    }

    fn request_notification_authorization(&mut self, cx: &mut Context<Self>) {
        if matches!(
            self.notification_state.permission,
            Permission::Known(Status::NotDetermined)
        ) {
            self.check_permission(Check::Request, cx);
        }
    }

    fn check_permission(&mut self, check: Check, cx: &mut Context<Self>) {
        let request = check == Check::Request;
        let enabling = check == Check::Enabling;
        if !request && !self.notification_state.permission.needs_check(enabling) {
            return;
        }
        let Some(profile) = cx.try_global::<Profile>() else {
            self.notification_state.permission = Permission::Known(Status::Unavailable);
            return;
        };
        let response = if request {
            profile.service.request_authorization()
        } else {
            profile.service.authorization_status()
        };
        let task = cx.spawn(async move |weak, cx| {
            let status = response.await.unwrap_or(Status::Unavailable);
            let _ = weak.update(cx, |pane, cx| {
                if pane
                    .notification_state
                    .permission
                    .resolve(status, &pane.preferences)
                {
                    pane.request_notification_authorization(cx);
                }
                cx.notify();
            });
        });
        self.notification_state.permission = if request {
            Permission::Requesting { _task: task }
        } else {
            Permission::Checking {
                _task: task,
                enabling,
            }
        };
        cx.notify();
    }
}

impl Permission {
    fn resolve(&mut self, status: Status, prefs: &SettingsPreferences) -> bool {
        let request = matches!(self, Self::Checking { enabling: true, .. })
            && status == Status::NotDetermined
            && prefs.notifications_enabled
            && prefs.system_notifications_enabled;
        *self = Self::Known(status);
        request
    }

    fn needs_check(&mut self, enable: bool) -> bool {
        if let Self::Checking { enabling, .. } = self {
            *enabling |= enable;
            return false;
        }
        !self.requesting()
    }

    pub(super) fn requesting(&self) -> bool {
        matches!(self, Self::Requesting { .. })
    }

    pub(super) fn test_failure(&self) -> &'static str {
        match self {
            Self::Known(Status::Denied) => "Notifications are off in System Settings",
            Self::Known(Status::Restricted) => "Notifications are restricted on this device",
            _ => "Couldn’t send the test notification",
        }
    }

    fn description(&self) -> &'static str {
        match self {
            Self::Unknown | Self::Checking { .. } => "Checking notification permission…",
            Self::Requesting { .. } => "Waiting for permission…",
            Self::Known(status) => match status {
                Status::NotDetermined => "Permission is needed for system notifications.",
                Status::Denied => "Off in System Settings.",
                Status::Provisional => "Allowed quietly by macOS.",
                Status::Authorized if cfg!(target_os = "macos") => "Allowed by macOS.",
                Status::Authorized if cfg!(windows) => "Allowed by Windows.",
                Status::Authorized => "Allowed.",
                Status::Restricted => "Notifications are restricted on this device.",
                Status::Managed => "Managed by your desktop environment.",
                Status::Unavailable => "Couldn’t check notification permission.",
            },
        }
    }

    fn action(&self, general: bool) -> Option<(&'static str, Action)> {
        match self {
            Self::Known(Status::NotDetermined) => Some((
                if general { "Grant" } else { "Allow…" },
                Action::new(SettingsPane::request_notification_authorization),
            )),
            Self::Known(Status::Authorized | Status::Provisional) if general => None,
            Self::Known(Status::Managed | Status::Restricted) => None,
            Self::Known(_) if cfg!(any(target_os = "macos", windows)) => Some((
                if general {
                    "Open System Settings"
                } else {
                    "Notification Settings…"
                },
                Action::new(|_, cx| open_settings(cx)),
            )),
            Self::Known(Status::Unavailable) => Some((
                "Retry",
                Action::new(SettingsPane::refresh_notification_authorization),
            )),
            _ => None,
        }
    }
}

pub(crate) fn permission_row(ui: &Ui) -> Div {
    let permission = &ui.pane.notification_state.permission;
    let granted = matches!(
        permission,
        Permission::Known(Status::Authorized | Status::Provisional)
    );
    let detail = if granted || matches!(permission, Permission::Known(Status::NotDetermined)) {
        "Chat alerts when an agent finishes or needs your input"
    } else {
        permission.description()
    };
    ui.line("Notifications", detail)
        .when(granted, |row| row.child(ui.note("Granted")))
        .when_some(permission.action(true), |row, (label, action)| {
            row.child(ui.button("notification-permission", label, action))
        })
}

pub(super) fn delivery_row(ui: &Ui) -> Div {
    let permission = &ui.pane.notification_state.permission;
    let settings = &ui.pane.preferences;
    let enabled = settings.notifications_enabled && settings.system_notifications_enabled;
    ui.line("System notifications", permission.description())
        .when_some(permission.action(false), |row, (label, action)| {
            row.child(
                ui.button("notification-permission", label, action)
                    .disabled(!enabled || ui.busy()),
            )
        })
}

fn open_settings(cx: &App) {
    #[cfg(target_os = "macos")]
    {
        let mut target =
            String::from("x-apple.systempreferences:com.apple.Notifications-Settings.extension");
        if let Some(id) = objc2_foundation::NSBundle::mainBundle().bundleIdentifier() {
            target.push_str("?id=");
            target.push_str(&id.to_string());
        }
        cx.open_url(&target);
    }
    #[cfg(windows)]
    cx.open_url("ms-settings:notifications");
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = cx;
}

#[cfg(test)]
mod tests {
    use super::{Delivery, Permission, SettingsPreferences, Status, Task};

    fn checking(enabling: bool) -> Permission {
        Permission::Checking {
            enabling,
            _task: Task::ready(()),
        }
    }

    #[test]
    fn only_a_newly_enabled_delivery_path_requests_a_check() {
        let mut prefs = SettingsPreferences::default();
        assert!(!Delivery::Chat.set(&mut prefs, false));
        assert!(Delivery::Chat.set(&mut prefs, true));
        assert!(!Delivery::Chat.set(&mut prefs, true));
        assert!(!Delivery::System.set(&mut prefs, false));
        assert!(!Delivery::Chat.set(&mut prefs, false));
        assert!(!Delivery::System.set(&mut prefs, true));
        assert!(!prefs.system_notifications_enabled);
        assert!(!Delivery::Chat.set(&mut prefs, true));
        prefs.notification_sounds_enabled = false;
        assert!(Delivery::System.set(&mut prefs, true));
        assert!(!prefs.notification_sounds_enabled);
    }

    #[test]
    fn enabling_during_a_passive_read_prompts_once_even_if_the_pane_refreshes() {
        let prefs = SettingsPreferences::default();
        let mut permission = checking(false);
        assert!(!permission.needs_check(true));
        assert!(!permission.needs_check(false));
        assert!(permission.resolve(Status::NotDetermined, &prefs));
        assert!(!permission.resolve(Status::NotDetermined, &prefs));
        let mut permission = Permission::Requesting {
            _task: Task::ready(()),
        };
        assert!(!permission.needs_check(true));
        assert!(!permission.resolve(Status::NotDetermined, &prefs));
        assert_eq!(
            permission.description(),
            "Permission is needed for system notifications."
        );
        assert_eq!(permission.action(false).unwrap().0, "Allow…");
    }

    #[test]
    fn restoration_denial_and_late_results_after_disable_never_prompt() {
        let prefs = SettingsPreferences::default();
        assert!(!checking(false).resolve(Status::NotDetermined, &prefs));
        for status in [
            Status::Denied,
            Status::Authorized,
            Status::Provisional,
            Status::Restricted,
            Status::Managed,
            Status::Unavailable,
        ] {
            let mut pending = checking(true);
            assert!(!pending.resolve(status, &prefs));
            assert!(matches!(pending, Permission::Known(value) if value == status));
        }
        for toggle in [Delivery::Chat, Delivery::System] {
            let mut prefs = prefs.clone();
            toggle.set(&mut prefs, false);
            assert!(!checking(true).resolve(Status::NotDetermined, &prefs));
        }
    }
}
