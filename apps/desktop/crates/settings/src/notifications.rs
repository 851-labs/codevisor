mod authorization;
mod catalog;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
mod sounds;
mod store;
mod voice;
mod wave;

use super::*;
pub(super) use authorization::permission_row;
use catalog::Sounds;
pub(super) use catalog::{default_sound, load};
use sounds::Alert;
use std::{path::Path, rc::Rc, time::Duration};
use store::SoundStore;
use tokio::sync::oneshot;
pub(super) use voice::preview;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotificationAuthorization {
    NotDetermined,
    Denied,
    Authorized,
    Provisional,
    Restricted,
    Managed,
    Unavailable,
}

pub trait NotificationService: Send + Sync + 'static {
    fn authorization_status(&self) -> oneshot::Receiver<NotificationAuthorization>;
    fn request_authorization(&self) -> oneshot::Receiver<NotificationAuthorization>;
    fn preview_sound(&self, path: &str) -> oneshot::Receiver<bool>;
    #[cfg(target_os = "macos")]
    fn set_sound_profile(&self, profile: &Path);
    #[cfg(target_os = "macos")]
    fn forget_prepared_sound(&self, path: Option<&str>) -> oneshot::Receiver<bool>;
}

struct Profile {
    store: SoundStore,
    service: Box<dyn NotificationService>,
}

impl gpui::Global for Profile {}

#[derive(Default)]
pub(super) struct NotificationState {
    permission: authorization::Permission,
    test: NotificationTest,
    preview: Option<Task<()>>,
}

#[derive(Default)]
enum NotificationTest {
    #[default]
    Idle,
    Sending,
    Result {
        delivered: bool,
        _timer: Task<()>,
    },
}

impl SettingsPane {
    pub fn configure_notifications(
        profile: &Path,
        service: impl NotificationService,
        cx: &mut App,
    ) {
        if let Some(previous) = cx.try_global::<Profile>() {
            previous.store.deactivate();
        }
        #[cfg(target_os = "macos")]
        service.set_sound_profile(profile);
        cx.set_global(Profile {
            store: SoundStore::new(profile),
            service: Box::new(service),
        });
    }

    pub fn reset_notification_profile(
        cx: &mut App,
    ) -> impl Future<Output = Result<()>> + Send + 'static + use<> {
        let profile = cx
            .has_global::<Profile>()
            .then(|| cx.global_mut::<Profile>());
        #[cfg(target_os = "macos")]
        let prepared = profile
            .as_ref()
            .map(|profile| profile.service.forget_prepared_sound(None));
        let reset = profile.map(|profile| profile.store.reset());
        async move {
            if let Some(reset) = reset {
                let result = reset.await;
                #[cfg(target_os = "macos")]
                if let Some(prepared) = prepared {
                    anyhow::ensure!(
                        prepared.await?,
                        "Couldn’t clear prepared notification sounds"
                    );
                }
                result?;
            }
            Ok(())
        }
    }

    pub fn test_notification_result(&mut self, delivered: bool, cx: &mut Context<Self>) {
        self.refresh_notification_authorization(cx);
        let timer = cx.spawn(async move |weak, cx| {
            cx.background_executor().timer(Duration::from_secs(3)).await;
            let _ = weak.update(cx, |pane, cx| {
                pane.notification_state.test = NotificationTest::Idle;
                cx.notify();
            });
        });
        self.notification_state.test = NotificationTest::Result {
            delivered,
            _timer: timer,
        };
        cx.notify();
    }

    fn send_notification_test(&mut self, cx: &mut Context<Self>) {
        if matches!(self.notification_state.test, NotificationTest::Sending) {
            return;
        }
        self.notification_state.test = NotificationTest::Sending;
        cx.emit(SettingsEvent::TestNotification);
    }
}

impl Screen for Sounds {
    fn body(&self, ui: &Ui) -> Div {
        let p = &ui.pane.preferences;
        let choices = Rc::new(self.choices(p));
        let on = p.notifications_enabled;
        let enabled = ui
            .line(
                "Chat notifications",
                "Get notified when a chat finishes or needs your input.",
            )
            .child(ui.toggle(
                "notify",
                "Chat notifications",
                on,
                Action::preference(|p| p.notifications_enabled = !p.notifications_enabled),
            ));
        let delivery = ui
            .line("Show notifications when Codevisor isn’t active", "")
            .child(
                ui.toggle(
                    "system",
                    "System notifications",
                    p.system_notifications_enabled,
                    Action::preference(|p| {
                        p.system_notifications_enabled = !p.system_notifications_enabled
                    }),
                )
                .disabled(!on || ui.busy()),
            );
        let play = ui.line("Play sounds", "").child(
            ui.toggle(
                "audio",
                "Play sounds",
                p.notification_sounds_enabled,
                Action::preference(|p| {
                    p.notification_sounds_enabled = !p.notification_sounds_enabled
                }),
            )
            .disabled(!on || ui.busy()),
        );
        ui.stack()
            .child(ui.section("", vec![enabled]))
            .child(ui.section("Delivery", vec![delivery, authorization::delivery_row(ui)]))
            .child(ui.section(
                "Sounds",
                vec![
                    play,
                    sounds::picker(ui, Alert::Finished, choices.clone()),
                    sounds::picker(ui, Alert::ActionRequired, choices.clone()),
                ],
            ))
            .child(sounds::custom_section(ui, &choices.custom))
            .child(ui.section("Test", vec![test_row(ui)]))
    }
}

impl NotificationState {
    fn test_message(&self) -> Option<&'static str> {
        match &self.test {
            NotificationTest::Idle => None,
            NotificationTest::Sending => Some("Sending…"),
            NotificationTest::Result {
                delivered: true, ..
            } => Some("Test sent"),
            NotificationTest::Result { .. } => Some(self.permission.test_failure()),
        }
    }
}

fn test_row(ui: &Ui) -> Div {
    let state = &ui.pane.notification_state;
    let test = ui
        .button(
            "test",
            "Send Test Notification",
            Action::new(SettingsPane::send_notification_test),
        )
        .disabled(
            ui.busy()
                || matches!(state.test, NotificationTest::Sending)
                || state.permission.requesting(),
        );
    row().gap(px(10.)).justify_between().child(test).when_some(
        state.test_message(),
        |row, message| {
            row.child(
                ui.note(message)
                    .id("test-notification-status")
                    .role(gpui::Role::Status)
                    .aria_label(message),
            )
        },
    )
}

#[cfg(test)]
mod tests;
