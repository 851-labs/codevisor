use super::*;
use std::time::{SystemTime, UNIX_EPOCH};

const SETTINGS: &str = "/v1/sync/settings";

#[derive(Deserialize)]
pub(super) struct Synced {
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
            .map(|e| e.timestamp)
            .max()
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

fn sync(key: &'static str, value: Value) -> Action {
    write_setting(SETTINGS, key.to_owned(), value)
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

struct General(Option<Synced>);

pub(super) fn local() -> Box<dyn Screen> {
    Box::new(General(None))
}

pub(super) async fn load(client: &Client) -> Result<Box<dyn Screen>> {
    Ok(Box::new(General(client.get(SETTINGS).await.ok())))
}

impl Screen for General {
    fn body(&self, ui: &Ui) -> Div {
        let mut view = ui.stack().child(preferences::section(&ui.local()));
        #[cfg(any(target_os = "linux", windows))]
        if let Some(registration) = desktop_ui::browser_sign_in::setting(ui.cx) {
            view = view.child(ui.section("Sign-In Links", vec![div().child(registration)]));
        }
        if let Some(settings) = &self.0 {
            view = view
                .child(retention(ui, settings))
                .child(permissions(ui))
                .child(privacy(ui, settings));
        } else if ui.pane.client().is_none() {
            view = view.child(permissions(ui)).child(ui.section(
                "Synced Settings",
                vec![ui.connect("Manage privacy and chat retention across your machines.")],
            ));
        } else if ui.pane.loading.is_some() {
            view = view
                .child(ui.empty("Loading privacy and chat retention…"))
                .child(permissions(ui));
        } else {
            let retry = ui.button("retry-sync", "Retry", Action::new(SettingsPane::refresh));
            let warning = ui
                .line("Unable to load privacy and chat retention.", "")
                .child(retry);
            view = view
                .child(permissions(ui))
                .child(ui.section("Synced Settings", vec![warning]));
        }
        let delete = Action::event(SettingsEvent::DeleteAppData).confirm(
            "Delete Rust Alpha’s local app data?",
            "This clears the current Rust Alpha profile and signs you out. Your projects and chats stay on their machines. This can’t be undone.",
            "Delete App Data",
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct PermissionLink {
    pub title: &'static str,
    url: &'static str,
}

pub(super) const ACCESSIBILITY: PermissionLink = PermissionLink {
    title: "Accessibility",
    url: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
};

pub(super) const SCREEN_RECORDING: PermissionLink = PermissionLink {
    title: "Screen Recording",
    url: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
};

impl PermissionLink {
    pub fn open(self, cx: &mut Context<SettingsPane>) {
        cx.open_url(self.url);
    }
}

fn permissions(ui: &Ui) -> Div {
    let links: &[PermissionLink] = if cfg!(target_os = "macos") {
        &[
            PermissionLink {
                title: "Full Disk Access",
                url: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
            },
            SCREEN_RECORDING,
            ACCESSIBILITY,
        ]
    } else if cfg!(target_os = "windows") {
        &[PermissionLink {
            title: "Microphone",
            url: "ms-settings:privacy-microphone",
        }]
    } else {
        &[]
    };
    let ui = ui.local();
    let mut rows = links
        .iter()
        .map(|&link| {
            ui.line(link.title, "").child(ui.button(
                link.title,
                "Open Settings…",
                Action::new(move |_, cx| link.open(cx)),
            ))
        })
        .collect::<Vec<_>>();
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
