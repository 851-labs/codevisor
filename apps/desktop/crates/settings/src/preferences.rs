use super::*;
use desktop_notifications::DeliveryPreferences;
use serde::Serialize;
use std::collections::BTreeMap;

const APPEARANCES: [(&str, &str); 3] = [("system", "System"), ("light", "Light"), ("dark", "Dark")];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct SettingsPreferences {
    #[serde(deserialize_with = "read_appearance")]
    pub theme: String,
    pub menu_bar_mode: bool,
    pub confirm_before_quitting: bool,
    pub confirm_before_closing_working_chat: bool,
    pub notifications_enabled: bool,
    pub system_notifications_enabled: bool,
    pub notification_sounds_enabled: bool,
    pub chat_finished_sound_path: String,
    pub action_required_sound_path: String,
    pub custom_sounds: Vec<String>,
    pub alpha_updates_enabled: bool,
    pub offline_developer_mode: bool,
    pub save_chat_previews: bool,
    #[serde(
        skip_serializing_if = "general::OfflineChoices::empty",
        deserialize_with = "read_offline_choices"
    )]
    pub offline_choices: general::OfflineChoices,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub harness_install_methods: BTreeMap<String, String>,
}

fn read_offline_choices<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<general::OfflineChoices, D::Error> {
    Ok(serde_json::from_value(Value::deserialize(deserializer)?).unwrap_or_default())
}

fn appearance(theme: &str) -> (&'static str, &'static str) {
    APPEARANCES
        .into_iter()
        .find(|(id, _)| *id == theme)
        .unwrap_or(APPEARANCES[0])
}

fn read_appearance<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let theme = Option::<String>::deserialize(deserializer)?.unwrap_or_default();
    Ok(appearance(&theme).0.into())
}

impl SettingsPreferences {
    pub fn notification_delivery(&self) -> DeliveryPreferences<'_> {
        DeliveryPreferences {
            enabled: self.notifications_enabled,
            system: self.system_notifications_enabled,
            sounds: self.notification_sounds_enabled,
            finished: &self.chat_finished_sound_path,
            action_required: &self.action_required_sound_path,
        }
    }

    pub(super) fn normalize_appearance(&mut self) {
        let (id, _) = appearance(&self.theme);
        if self.theme != id {
            self.theme = id.into();
        }
    }
}

impl Default for SettingsPreferences {
    fn default() -> Self {
        let delivery = DeliveryPreferences::default();
        Self {
            theme: "system".into(),
            menu_bar_mode: false,
            confirm_before_quitting: true,
            confirm_before_closing_working_chat: true,
            notifications_enabled: delivery.enabled,
            system_notifications_enabled: delivery.system,
            notification_sounds_enabled: delivery.sounds,
            chat_finished_sound_path: delivery.finished.to_owned(),
            action_required_sound_path: delivery.action_required.to_owned(),
            custom_sounds: vec![],
            alpha_updates_enabled: false,
            offline_developer_mode: false,
            save_chat_previews: false,
            offline_choices: general::OfflineChoices::default(),
            harness_install_methods: BTreeMap::new(),
        }
    }
}

impl Action {
    pub(super) fn preference(edit: impl Fn(&mut SettingsPreferences) + 'static) -> Self {
        Self::new(move |pane, cx| {
            edit(&mut pane.preferences);
            pane.changed(cx);
        })
    }
}

pub(super) fn section(ui: &Ui) -> Div {
    let preferences = &ui.pane.preferences;
    let quit_title = "Ask before quitting";
    let quit = ui.toggle(
        "quit",
        quit_title,
        preferences.confirm_before_quitting,
        Action::preference(|p| p.confirm_before_quitting = !p.confirm_before_quitting),
    );
    let close_title = "Ask before closing a working chat";
    let close = ui.toggle(
        "close-chat",
        close_title,
        preferences.confirm_before_closing_working_chat,
        Action::preference(|p| {
            p.confirm_before_closing_working_chat = !p.confirm_before_closing_working_chat
        }),
    );
    let quit_action = if cfg!(target_os = "macos") {
        "press ⌘Q"
    } else {
        "quit"
    };
    let rows = vec![
        div().child(login::OpenAtLogin),
        tray(ui, preferences.menu_bar_mode),
        appearance_row(ui),
        ui.line(quit_title, "").child(quit),
        ui.line(close_title, "").child(close),
        ui.line("Machine setup", "").child(ui.button(
            "show-setup",
            "Show Setup…",
            Action::event(SettingsEvent::Setup),
        )),
    ];
    let explanation = format!(
        "Shows a confirmation when you {quit_action}, or close a chat while its agent is still working, so a stray keystroke can't close something you're relying on."
    );
    ui.section("General", rows).child(ui.note(explanation))
}

fn tray(ui: &Ui, enabled: bool) -> Div {
    let title = if cfg!(target_os = "macos") {
        "Menu bar mode"
    } else {
        "System tray mode"
    };
    let location = if cfg!(target_os = "macos") {
        "menu bar"
    } else {
        "system tray"
    };
    let (prompt, message, button) = if enabled {
        (
            format!("Turn off {location} mode?"),
            "Codevisor will run as a regular app. Your chats keep running.".to_owned(),
            "Turn Off",
        )
    } else {
        (
            format!("Turn on {location} mode?"),
            format!(
                "Codevisor will move to the {location} and stop sending notifications on this device. Your chats keep running."
            ),
            "Turn On",
        )
    };
    let action =
        Action::event(SettingsEvent::MenuBarMode(!enabled)).review(prompt, message, button);
    ui.line(title, "")
        .child(ui.toggle("menu-bar-mode", title, enabled, action))
}

fn appearance_row(ui: &Ui) -> Div {
    let (selected, title) = appearance(&ui.pane.preferences.theme);
    let items = APPEARANCES
        .into_iter()
        .map(|(id, label)| {
            let choose = Action::new(move |pane, cx| {
                pane.preferences.theme = id.into();
                cx.emit(SettingsEvent::Theme(id.into()));
                pane.changed(cx);
            });
            (label.into(), id == selected, choose)
        })
        .collect();
    ui.line("Appearance", "")
        .child(ui.menu("theme", title, items))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preferences_round_trip_and_missing_keys_use_swift_defaults() {
        let preferences: SettingsPreferences =
            serde_json::from_value(json!({"theme":"dark","notificationsEnabled":false})).unwrap();
        assert!(
            preferences.confirm_before_quitting && preferences.confirm_before_closing_working_chat
        );
        assert!(!preferences.notifications_enabled);
        assert_eq!(serde_json::to_value(preferences).unwrap()["theme"], "dark");
    }

    #[test]
    fn offline_developer_mode_is_opt_in_and_local_to_the_profile() {
        let mut preferences: SettingsPreferences = serde_json::from_value(json!({})).unwrap();
        assert!(!preferences.offline_developer_mode);
        preferences.offline_developer_mode = true;
        let saved = serde_json::to_value(&preferences).unwrap();
        assert_eq!(saved["offlineDeveloperMode"], true);
        assert_eq!(
            serde_json::from_value::<SettingsPreferences>(saved).unwrap(),
            preferences
        );
        assert!(!SettingsPreferences::default().offline_developer_mode);
    }

    #[test]
    fn delivery_uses_the_saved_sound_for_each_event_and_preserves_independent_switches() {
        assert_eq!(
            SettingsPreferences::default().notification_delivery(),
            DeliveryPreferences::default()
        );
        let saved = json!({
            "notificationsEnabled":true,
            "systemNotificationsEnabled":false,
            "notificationSoundsEnabled":true,
            "chatFinishedSoundPath":"finished.wav",
            "actionRequiredSoundPath":"needs attention.wav"
        });
        let prefs: SettingsPreferences = serde_json::from_value(saved.clone()).unwrap();
        assert_eq!(
            prefs.notification_delivery(),
            DeliveryPreferences {
                enabled: true,
                system: false,
                sounds: true,
                finished: "finished.wav",
                action_required: "needs attention.wav"
            }
        );
        let encoded = serde_json::to_value(prefs).unwrap();
        for (key, value) in saved.as_object().unwrap() {
            assert_eq!(encoded[key], *value);
        }
    }

    #[test]
    fn restoring_an_unknown_appearance_preserves_confirmation_choices_and_ignores_login() {
        let preferences: SettingsPreferences = serde_json::from_value(json!({
            "theme": "future",
            "confirmBeforeQuitting": false,
            "confirmBeforeClosingWorkingChat": true,
            "openAtLogin": true
        }))
        .unwrap();
        assert_eq!(preferences.theme, "system");
        assert!(!preferences.confirm_before_quitting);
        assert!(preferences.confirm_before_closing_working_chat);
        assert!(
            serde_json::to_value(preferences)
                .unwrap()
                .get("openAtLogin")
                .is_none()
        );
    }
}

#[cfg(test)]
mod offline_tests {
    use super::SettingsPreferences;
    use serde_json::json;

    #[test]
    fn offline_choices_survive_the_profile_round_trip_without_claiming_other_keys() {
        let original = SettingsPreferences {
            offline_choices: serde_json::from_value(json!({
                "pending": {"shareAnalytics": false, "archivedChatRetention": "never"}
            }))
            .unwrap(),
            ..SettingsPreferences::default()
        };
        let stored = serde_json::to_value(&original).unwrap();
        assert_eq!(
            stored["offlineChoices"]["pending"],
            json!({
                "shareAnalytics": false, "archivedChatRetention": "never"
            })
        );
        assert_eq!(
            serde_json::from_value::<SettingsPreferences>(stored).unwrap(),
            original
        );
        assert_eq!(
            serde_json::from_value::<SettingsPreferences>(json!({})).unwrap(),
            SettingsPreferences::default()
        );
    }
}
