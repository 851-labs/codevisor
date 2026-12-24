use super::{Simulator, message};
use crate::ScreenPane;
use desktop_ui::run;
use gpui::Context;
use serde_json::{Value, json};

#[derive(Debug, PartialEq)]
pub(super) enum Change {
    Boot,
    Shutdown,
    Restart,
    Delete,
    Rename(String),
}

impl Change {
    pub fn status(&self) -> &'static str {
        match self {
            Self::Boot => "Starting…",
            Self::Shutdown => "Shutting Down…",
            Self::Restart => "Restarting…",
            Self::Delete => "Deleting…",
            Self::Rename(_) => "Renaming…",
        }
    }

    pub fn interrupts_stream(&self) -> bool {
        !matches!(self, Self::Rename(_))
    }

    fn request(&self, id: &str) -> (&'static str, Value) {
        let action = match self {
            Self::Boot => "boot",
            Self::Shutdown => "shutdown",
            Self::Restart => "restart",
            Self::Delete => "delete",
            Self::Rename(name) => {
                return (
                    "/v1/simulators/devices/rename",
                    json!({"udid":id,"name":name.trim()}),
                );
            }
        };
        (
            "/v1/simulators/devices/action",
            json!({"udid":id,"action":action}),
        )
    }
}

impl Simulator {
    fn action_succeeded(&mut self, id: String) {
        if matches!(
            self.pending.get(&id),
            Some(Change::Boot | Change::Shutdown | Change::Restart)
        ) {
            self.awaiting_refresh.push(id);
        } else {
            self.pending.remove(&id);
        }
    }

    pub(super) fn finish_refresh(&mut self) {
        for id in self.awaiting_refresh.drain(..) {
            self.pending.remove(&id);
        }
    }
}

impl ScreenPane {
    pub(super) fn action(&mut self, action: Change, cx: &mut Context<Self>) {
        if let Some(udid) = self.preferred.clone() {
            self.device_action(udid, action, cx);
        }
    }

    pub(super) fn device_action(&mut self, id: String, action: Change, cx: &mut Context<Self>) {
        if self.sim.pending.contains_key(&id) {
            return;
        }
        if action.interrupts_stream() && self.preferred.as_ref() == Some(&id) {
            self.release(cx);
            self.disconnect(cx);
        }
        let (path, body) = action.request(&id);
        let deleting = action == Change::Delete;
        self.sim.pending.insert(id.clone(), action);
        let client = self.client.clone();
        run(
            cx,
            async move { client.post::<Value>(path, &body).await },
            move |pane, result, cx| {
                if let Err(error) = result {
                    pane.sim.pending.remove(&id);
                    pane.alert = Some(message(&error));
                    pane.sync_device(cx);
                } else {
                    if deleting {
                        if let Some(list) = &mut pane.sim.list {
                            list.devices.retain(|device| device.udid != id);
                        }
                        if pane.preferred.as_ref() == Some(&id) {
                            pane.choose(None, cx);
                        }
                    }
                    pane.sim.action_succeeded(id);
                }
                pane.refresh(cx);
            },
        )
        .detach();
        cx.notify();
    }

    pub(super) fn create_device(&mut self, body: Value, cx: &mut Context<Self>) {
        if self.sim.creating {
            return;
        }
        self.sim.creating = true;
        let client = self.client.clone();
        run(
            cx,
            async move { client.post::<Value>("/v1/simulators/devices", &body).await },
            |pane, result, cx| {
                pane.sim.creating = false;
                match result {
                    Ok(_) => pane.refresh(cx),
                    Err(e) => pane.alert = Some(message(&e)),
                }
            },
        )
        .detach();
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stale_catalog_cannot_restore_controls_while_waiting_for_the_new_device_state() {
        let mut sim = Simulator::default();
        sim.pending.insert("A".into(), Change::Shutdown);
        sim.pending.insert("B".into(), Change::Restart);
        sim.finish_refresh();
        assert_eq!(sim.activity("A"), Some("Shutting Down…"));
        sim.action_succeeded("A".into());
        assert_eq!(sim.activity("A"), Some("Shutting Down…"));
        sim.finish_refresh();
        assert_eq!(sim.activity("A"), None);
        assert_eq!(sim.activity("B"), Some("Restarting…"));
        sim.action_succeeded("B".into());
        sim.finish_refresh();
        assert_eq!(sim.activity("B"), None);
    }

    #[test]
    fn simulator_lifecycle_and_rename_have_distinct_payloads_and_stream_effects() {
        let rename = Change::Rename("  Pocket  ".into());
        assert!(!rename.interrupts_stream());
        assert_eq!(
            rename.request("B"),
            (
                "/v1/simulators/devices/rename",
                json!({"udid":"B","name":"Pocket"})
            )
        );
        for (action, key) in [
            (Change::Boot, "boot"),
            (Change::Shutdown, "shutdown"),
            (Change::Restart, "restart"),
            (Change::Delete, "delete"),
        ] {
            assert!(action.interrupts_stream());
            assert_eq!(
                action.request("A"),
                (
                    "/v1/simulators/devices/action",
                    json!({"udid":"A","action":key})
                )
            );
        }
    }
}
