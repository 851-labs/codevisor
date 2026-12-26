use super::*;
use std::time::{SystemTime, UNIX_EPOCH};

mod choices;
mod delivery;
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
        let mut view = ui.stack().child(preferences::section(&ui.local()));
        #[cfg(any(target_os = "linux", windows))]
        if let Some(registration) = desktop_ui::browser_sign_in::setting(ui.cx) {
            view = view.child(ui.section("Sign-In Links", vec![div().child(registration)]));
        }
        view = sharing::sections(view, ui, self.0.as_ref());
        let delete = Action::event(SettingsEvent::DeleteAppData).confirm(
            "Delete Rust Alpha’s local app data?",
            "This clears the current Rust Alpha profile and signs you out. Your projects and chats stay on their machines. This can’t be undone.",
            "Delete App Data",
        );
        view.child(ui.section("Data",vec![
            saved_previews::row(&ui.local()),
            ui.line("Delete app data","Removes local caches, sign-in, and settings. Projects and chats on your machines aren’t changed.")
                .child(ui.button("delete-local","Delete…",delete).danger())
        ]))
    }
}

fn permissions(ui: &Ui) -> Div {
    use desktop_ui::permissions::{ACCESSIBILITY, FULL_DISK, MICROPHONE, SCREEN_RECORDING};

    let ui = ui.local();
    let links: &[_] = if cfg!(target_os = "macos") {
        &[
            (
                FULL_DISK,
                "Lets Codevisor access protected folders on this Mac.",
            ),
            (
                SCREEN_RECORDING,
                "Lets Computer Use see app windows. Restart the host app after granting access.",
            ),
            (
                ACCESSIBILITY,
                "Lets Computer Use read and interact with controls.",
            ),
        ]
    } else if cfg!(target_os = "windows") {
        &[(MICROPHONE, "Lets you use your microphone for calls.")]
    } else {
        &[]
    };
    let mut rows = links
        .iter()
        .map(|&(link, detail)| {
            ui.line(link.title, detail).child(
                ui.button(
                    link.title,
                    "Open Settings…",
                    Action::new(move |_, cx| link.open(cx)),
                )
                .accessibility_label(format!("Open {} settings", link.title)),
            )
        })
        .collect::<Vec<_>>();
    if cfg!(target_os = "macos") {
        rows.push(ui.note("These links open settings on this Mac. For Computer Use, grant access to the Codevisor app on the Mac running your chat."));
    }
    rows.push(notifications::permission_row(&ui));
    ui.section("Permissions", rows)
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
