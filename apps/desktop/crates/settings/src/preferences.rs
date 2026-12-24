use super::*;
use serde::Serialize;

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
    pub(super) fn normalize_appearance(&mut self) {
        let (id, _) = appearance(&self.theme);
        if self.theme != id {
            self.theme = id.into();
        }
    }
}

impl Default for SettingsPreferences {
    fn default() -> Self {
        let sound = notifications::default_sound().to_owned();
        Self {
            theme: "system".into(),
            menu_bar_mode: false,
            confirm_before_quitting: true,
            confirm_before_closing_working_chat: true,
            notifications_enabled: true,
            system_notifications_enabled: true,
            notification_sounds_enabled: true,
            chat_finished_sound_path: sound.clone(),
            action_required_sound_path: sound,
            custom_sounds: vec![],
            alpha_updates_enabled: false,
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
