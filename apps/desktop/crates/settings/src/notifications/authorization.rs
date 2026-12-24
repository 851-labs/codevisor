use super::*;
use NotificationAuthorization as Status;

#[derive(Default)]
pub(super) enum Permission {
    #[default]
    Unknown,
    Checking {
        _task: Task<()>,
    },
    Requesting {
        _task: Task<()>,
    },
    Known(Status),
}

impl SettingsPane {
    pub(crate) fn refresh_notification_authorization(&mut self, cx: &mut Context<Self>) {
        if !self.notification_state.permission.requesting() {
            self.check_permission(false, cx);
        }
    }

    fn request_notification_authorization(&mut self, cx: &mut Context<Self>) {
        if matches!(
            self.notification_state.permission,
            Permission::Known(Status::NotDetermined)
        ) {
            self.check_permission(true, cx);
        }
    }

    fn check_permission(&mut self, request: bool, cx: &mut Context<Self>) {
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
                pane.notification_state.permission = Permission::Known(status);
                cx.notify();
            });
        });
        self.notification_state.permission = if request {
            Permission::Requesting { _task: task }
        } else {
            Permission::Checking { _task: task }
        };
        cx.notify();
    }
}

impl Permission {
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
                Status::NotDetermined => "Codevisor hasn’t asked for permission yet.",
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
