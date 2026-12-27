use super::*;
use std::time::{SystemTime, UNIX_EPOCH};

mod choices;
mod delivery;
mod layout;
mod permissions;
mod sharing;
use choices::Choices;
pub use choices::OfflineChoices;
use delivery::Live;

const SETTINGS: &str = "/v1/sync/settings";

#[derive(Deserialize)]
pub(super) struct Synced {
    entries: Vec<Entry>,
}
#[derive(Deserialize, PartialEq)]
struct Entry {
    key: String,
    value: Value,
    #[serde(default)]
    deleted: bool,
    timestamp: Stamp,
}
#[derive(Deserialize, Clone, Default, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
struct Stamp {
    wall_ms: u64,
    counter: u64,
    #[serde(default)]
    device_id: String,
}

impl Synced {
    fn record(&self, key: &str) -> Option<&Entry> {
        self.entries.iter().find(|e| e.key == key)
    }

    pub(super) fn get(&self, key: &str) -> &Value {
        self.entries
            .iter()
            .find(|e| e.key == key && !e.deleted)
            .map(|e| &e.value)
            .unwrap_or(&Value::Null)
    }
    fn write(&self, key: &str, value: &Value, now: u64, device: &str) -> Value {
        json!({"entries":[self.entry(key, value, now, device)]})
    }
    pub(super) fn entry(&self, key: &str, value: &Value, now: u64, device: &str) -> Value {
        let latest = self
            .entries
            .iter()
            .map(|e| &e.timestamp)
            .max()
            .cloned()
            .unwrap_or_default();
        let counter = if latest.wall_ms >= now {
            latest.counter.saturating_add(1)
        } else {
            0
        };
        json!({
            "key": key,
            "value": value,
            "timestamp": {"wallMs": now.max(latest.wall_ms), "counter": counter, "deviceId": device}
        })
    }
}

pub(super) fn write_setting(path: &'static str, key: String, value: Value) -> Action {
    Action::with_client(move |pane, client, cx| {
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

struct General(Option<Live>);

impl SettingsPane {
    pub(super) fn load_general(&mut self, client: Option<Client>, cx: &mut Context<Self>) {
        self.screen = Some(Box::new(General(None)));
        let Some(client) = client else { return };
        let origin = client.connection_id();
        self.loading = Some(desktop_ui::run(
            cx,
            Live::load(client),
            move |pane, result, cx| {
                if pane.client().is_none_or(|c| c.connection_id() != origin)
                    || pane.current_tab() != SettingsTab::General
                {
                    return;
                }
                pane.loading = None;
                let live = result.ok();
                if let Some(settings) = &live {
                    pane.remember_choices(settings.choices, cx);
                }
                pane.display(Box::new(General(live)), cx);
            },
        ));
    }

    fn remember_choices(&mut self, latest: Choices, cx: &mut Context<Self>) {
        let local = &mut self.preferences.offline_choices;
        if local.last_seen != Some(latest) {
            local.last_seen = Some(latest);
            self.changed(cx);
        }
    }
}

impl Screen for General {
    fn body(&self, ui: &Ui) -> Div {
        let local = ui.local();
        let mut general = preferences::switches(&local);
        let mut device = device_rows(&local);
        let development =
            cfg!(debug_assertions) || std::env::var_os("CODEVISOR_DESKTOP_WORKTREE").is_some();
        let login_group = if development {
            &mut device
        } else {
            &mut general
        };
        login_group.insert(0, div().child(login::OpenAtLogin));

        let view =
            layout::form(ui).child(layout::section(ui, "General", general, confirmation_note()));
        let view = sharing::sections(view, ui, self.0.as_ref())
            .child(data(ui))
            .child(layout::section(ui, "This Device", device, ""));

        #[cfg(any(target_os = "linux", windows))]
        if let Some(registration) = desktop_ui::browser_sign_in::setting(ui.cx) {
            return view.child(layout::section(
                ui,
                "Sign-In Links",
                vec![div().child(registration)],
                "",
            ));
        }
        view
    }
}

fn confirmation_note() -> String {
    let quit_action = if cfg!(target_os = "macos") {
        "press ⌘Q"
    } else {
        "quit"
    };
    format!(
        "Shows a confirmation when you {quit_action}, or close a chat while its agent is still working, so a stray keystroke can't close something you're relying on."
    )
}

fn data(ui: &Ui) -> Div {
    let delete = Action::event(SettingsEvent::DeleteAppData).confirm(
        "Delete Rust Alpha’s local app data?",
        "This clears the current Rust Alpha profile and signs you out. Your projects and chats stay on their machines. This can’t be undone.",
        "Delete App Data",
    );
    let labels = layout::labels(
        ui,
        "Delete app data",
        "Removes local caches, sign-in, and settings. Projects and chats on your machines aren’t changed.",
    );
    let deletion = row()
        .gap(px(16.))
        .child(labels.gap(px(3.)))
        .child(ui.button("delete-local", "Delete…", delete).danger());
    layout::section(ui, "Data", vec![deletion], "")
}

fn device_rows(ui: &Ui) -> Vec<Div> {
    vec![
        preferences::appearance_row(ui),
        saved_previews::row(ui),
        ui.line("Machine setup", "").child(ui.button(
            "show-setup",
            "Show Setup…",
            Action::event(SettingsEvent::Setup),
        )),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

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
