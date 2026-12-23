use super::*;
use serde::Serialize;
use std::time::{SystemTime, UNIX_EPOCH};

const SETTINGS: &str = "/v1/sync/settings";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct SettingsPreferences {
    pub theme: String,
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

impl Default for SettingsPreferences {
    fn default() -> Self {
        let sound = notifications::default_sound().to_owned();
        Self {
            theme: "system".into(),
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

#[derive(Deserialize)]
struct Synced {
    entries: Vec<Entry>,
}
#[derive(Deserialize)]
struct Entry {
    key: String,
    value: Value,
    #[serde(default)]
    deleted: bool,
    timestamp: Stamp,
}
#[derive(Deserialize, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
struct Stamp {
    wall_ms: u64,
    counter: u64,
}

impl Synced {
    fn get(&self, key: &str) -> &Value {
        self.entries
            .iter()
            .find(|e| e.key == key && !e.deleted)
            .map(|e| &e.value)
            .unwrap_or(&Value::Null)
    }
    fn write(&self, key: &str, value: &Value, now: u64, device: &str) -> Value {
        let latest = self
            .entries
            .iter()
            .map(|e| e.timestamp)
            .max()
            .unwrap_or_default();
        let counter = if latest.wall_ms >= now {
            latest.counter.saturating_add(1)
        } else {
            0
        };
        json!({"entries":[{"key":key,"value":value,"timestamp":{"wallMs":now.max(latest.wall_ms),"counter":counter,"deviceId":device}}]})
    }
}

fn sync(key: &'static str, value: Value) -> Action {
    write_setting(SETTINGS, key.to_owned(), value)
}

pub(super) fn write_setting(path: &'static str, key: String, value: Value) -> Action {
    Action::new(move |pane, cx| {
        let client = pane.client.clone();
        let value = value.clone();
        let key = key.clone();
        pane.run(
            cx,
            async move {
                let document: Synced = client.get(path).await?;
                let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
                let body = document.write(&key, &value, now, &uuid::Uuid::new_v4().to_string());
                let result: Synced = client.put(path, &body).await?;
                Ok(result.get(&key) == &value)
            },
            |pane, applied, cx| {
                pane.saved(cx);
                if !applied {
                    pane.message = Some(
                        "A newer change was received. Check the setting and try again.".into(),
                    );
                }
            },
        );
    })
}

struct General(Option<Synced>);
pub(super) async fn load(client: &Client) -> Result<Box<dyn Screen>> {
    Ok(Box::new(General(client.get(SETTINGS).await.ok())))
}

impl Screen for General {
    fn body(&self, ui: &Ui) -> Div {
        let p = &ui.pane.preferences;
        let themes = [("system", "System"), ("light", "Light"), ("dark", "Dark")];
        let theme = themes
            .iter()
            .find(|(id, _)| *id == p.theme)
            .map_or("System", |t| t.1);
        let options = themes
            .into_iter()
            .map(|(id, label)| {
                (
                    label.into(),
                    id == p.theme,
                    Action::new(move |pane, cx| {
                        pane.preferences.theme = id.into();
                        cx.emit(SettingsEvent::Theme(id.into()));
                        pane.changed(cx);
                    }),
                )
            })
            .collect();
        let quit = ui.toggle(
            "quit",
            "Ask before quitting",
            p.confirm_before_quitting,
            Action::preference(|p| p.confirm_before_quitting = !p.confirm_before_quitting),
        );
        let working = ui.toggle(
            "close-chat",
            "Ask before closing a working chat",
            p.confirm_before_closing_working_chat,
            Action::preference(|p| {
                p.confirm_before_closing_working_chat = !p.confirm_before_closing_working_chat
            }),
        );
        let general = ui.section("General", vec![
            ui.line("Appearance", "").child(ui.menu("theme", theme, options)),
            ui.line("Ask before quitting", "").child(quit),
            ui.line("Ask before closing a working chat", "").child(working),
        ]).child(ui.note("Shows a confirmation when you quit, or close a chat while its agent is still working."));
        let mut view = ui.stack().child(general);
        if let Some(settings) = &self.0 {
            view = view
                .child(retention(ui, settings))
                .children(permissions(ui))
                .child(privacy(ui, settings));
        } else {
            view = view.children(permissions(ui)).child(ui.section(
                "Synced Settings",
                vec![ui.line("Unable to load privacy and chat retention.","")
                .child(ui.button("retry-sync","Retry",Action::new(SettingsPane::refresh)))],
            ));
        }
        let delete = Action::event(SettingsEvent::DeleteAppData).confirm(
            "Delete Codevisor’s app data on this device?",
            "This can’t be undone. Codevisor will restart signed out, with default settings.",
            "Delete and Restart",
        );
        view.child(ui.section("Data",vec![ui.line("Delete app data","Removes local caches, sign-in, and settings. Projects and chats on your machines aren’t changed.")
            .child(ui.button("delete-local","Delete…",delete).danger())]))
    }
}

fn retention(ui: &Ui, settings: &Synced) -> Div {
    let choices = [
        ("7-days", "After 7 days"),
        ("30-days", "After 30 days"),
        ("90-days", "After 90 days"),
        ("never", "Never"),
    ];
    let selected = settings.get("archivedChatRetention").as_str();
    let index = choices
        .iter()
        .position(|(id, _)| Some(*id) == selected)
        .unwrap_or(1);
    let items = choices
        .into_iter()
        .enumerate()
        .map(|(i, (id, label))| {
            let mut action = sync("archivedChatRetention", json!(id));
            if i < index {
                action = action.confirm(
                    "Delete archived chats sooner?",
                    format!(
                        "{} on all your machines. Older chats and attachments can’t be recovered.",
                        label
                    ),
                    "Change Retention",
                );
            }
            (label.into(), i == index, action)
        })
        .collect();
    ui.section("Archived Chats",vec![ui.line("Delete archived chats","").child(ui.menu("retention",choices[index].1,items))])
        .child(ui.note("Archived chats and their attachments are deleted on all your machines after this long. So are images left in a draft."))
}

fn privacy(ui: &Ui, settings: &Synced) -> Div {
    let rows = [
        ("shareAnalytics", "Share usage analytics"),
        ("shareCrashReports", "Send crash and error reports"),
    ]
    .into_iter()
    .map(|(key, title)| {
        let on = settings.get(key).as_bool().unwrap_or(true);
        ui.line(title, "")
            .child(ui.toggle(key, title, on, sync(key, json!(!on))))
    })
    .collect();
    ui.section("Privacy",rows).child(ui.note("Anonymous, and applies to every computer on your account. Prompts, responses, code, file paths, browser content, and terminal commands are never included."))
}

fn permissions(ui: &Ui) -> Option<Div> {
    let links: &[(&str, &str)] = if cfg!(target_os = "macos") {
        &[
            (
                "Full Disk Access",
                "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
            ),
            (
                "Screen Recording",
                "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
            ),
            (
                "Accessibility",
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
            ),
            (
                "Notifications",
                "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
            ),
        ]
    } else if cfg!(target_os = "windows") {
        &[
            ("Notifications", "ms-settings:notifications"),
            ("Microphone", "ms-settings:privacy-microphone"),
        ]
    } else {
        &[]
    };
    (!links.is_empty()).then(|| {
        ui.section(
            "Permissions",
            links
                .iter()
                .map(|&(title, url)| {
                    ui.line(title, "").child(ui.button(
                        title,
                        "Open Settings…",
                        Action::new(move |_, cx| cx.open_url(url)),
                    ))
                })
                .collect(),
        )
    })
}

#[derive(Deserialize)]
pub(super) struct Flags {
    flags: Vec<Flag>,
}
#[derive(Deserialize)]
struct Flag {
    id: String,
    title: String,
    description: String,
    enabled: bool,
}
impl Flags {
    pub fn enabled(&self, id: &str) -> bool {
        self.flags.iter().any(|flag| flag.id == id && flag.enabled)
    }
}

pub(super) async fn developer(client: &Client) -> Result<Box<dyn Screen>> {
    Ok(Box::new(client.get::<Flags>("/v1/feature-flags").await?))
}

impl Screen for Flags {
    fn body(&self, ui: &Ui) -> Div {
        let alpha = ui.pane.preferences.alpha_updates_enabled;
        let options = [("Stable", false), ("Alpha", true)]
            .into_iter()
            .map(|(title, value)| {
                (
                    title.into(),
                    alpha == value,
                    Action::preference(move |p| p.alpha_updates_enabled = value),
                )
            })
            .collect();
        let detail = if alpha {
            "The newest build from main, every 30 minutes. Expect some instability."
        } else {
            "Tested releases, published when a version is ready."
        };
        let channel = ui.line("Update channel", detail).child(ui.menu(
            "channel",
            if alpha { "Alpha" } else { "Stable" },
            options,
        ));
        let rows = self
            .flags
            .iter()
            .map(|flag| {
                let change = Call::Put(
                    format!("/v1/feature-flags/{}", segment(&flag.id)),
                    json!({"enabled":!flag.enabled}),
                )
                .then(|pane, _: Flag, cx| {
                    pane.refresh_flags(cx);
                    pane.saved(cx);
                });
                ui.line(flag.title.clone(), flag.description.clone())
                    .child(ui.toggle(flag.id.clone(), flag.title.clone(), flag.enabled, change))
            })
            .collect();
        ui.stack()
            .child(ui.section("App Version", vec![channel]))
            .child(ui.section("Experimental Features", rows))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Voice {
    has_api_key: bool,
    voice: String,
    voices: Vec<VoiceOption>,
}
#[derive(Deserialize)]
struct VoiceOption {
    id: String,
    title: String,
    detail: String,
}

pub(super) async fn voice(client: &Client) -> Result<Box<dyn Screen>> {
    Ok(Box::new(client.get::<Voice>("/v1/voice/settings").await?))
}

impl Screen for Voice {
    fn body(&self, ui: &Ui) -> Div {
        let key = Action::edit(|| {
            Form::new("OpenAI API Key", "Save", |v| {
                Ok(Call::Put("/v1/voice/settings".into(), json!({"apiKey":v.text("key")})).save())
            })
            .field(Field::new("key", "API key").secret().required())
            .note("The key is synced across your machines.")
        });
        let remove = Call::Put("/v1/voice/settings".into(), json!({"apiKey":""}))
            .save()
            .confirm(
                "Remove the OpenAI API key?",
                "Voice calls will be unavailable on your machines until you add a key.",
                "Remove",
            );
        let api = ui
            .line(
                "OpenAI API key",
                if self.has_api_key {
                    "Configured"
                } else {
                    "Required for voice calls"
                },
            )
            .child(ui.button(
                "voice-key",
                if self.has_api_key {
                    "Replace…"
                } else {
                    "Add…"
                },
                key,
            ))
            .when(self.has_api_key, |r| {
                r.child(ui.button("remove-key", "Remove…", remove).danger())
            });
        let rows = self
            .voices
            .iter()
            .map(|voice| {
                let selected = self.voice == voice.id;
                let pick = Call::Put("/v1/voice/settings".into(), json!({"voice":voice.id})).save();
                let preview = notifications::preview(voice.id.clone());
                ui.line(voice.title.clone(), voice.detail.clone())
                    .child(
                        ui.button(format!("preview-{}", voice.id), "Play", preview)
                            .disabled(!self.has_api_key || ui.busy()),
                    )
                    .child(
                        ui.button(
                            voice.id.clone(),
                            if selected { "Selected" } else { "Select" },
                            pick,
                        )
                        .disabled(selected || ui.busy()),
                    )
            })
            .collect();
        ui.stack()
            .child(ui.section("Account", vec![api]))
            .child(ui.section("Voice", rows))
    }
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
    fn sync_writes_only_the_changed_key_and_advances_past_tombstones() {
        let doc:Synced=serde_json::from_value(json!({"entries":[
            {"key":"shareAnalytics","value":true,"deleted":true,"timestamp":{"wallMs":10,"counter":4}},
            {"key":"other","value":"kept","timestamp":{"wallMs":9,"counter":9}}
        ]})).unwrap();
        assert!(doc.get("shareAnalytics").is_null());
        let next = doc.write("shareAnalytics", &json!(false), 8, "device");
        assert_eq!(
            next,
            json!({"entries":[{"key":"shareAnalytics","value":false,"timestamp":{"wallMs":10,"counter":5,"deviceId":"device"}}]})
        );
        assert_eq!(
            doc.write("other", &json!("new"), 11, "device")["entries"][0]["timestamp"]["counter"],
            0
        );
    }
}
