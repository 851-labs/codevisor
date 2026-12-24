use crate::{
    ScreenEvent, ScreenPane, preferences,
    selection::DisplayRequest,
    session::{Command, Snapshot},
};
use gpui::Context;
use serde_json::{Value, json};

#[derive(Debug, PartialEq, Eq)]
enum Choice {
    Display(Option<String>),
    Simulator(Option<String>),
}

impl Choice {
    fn read(metadata: Option<&str>, simulator: bool) -> Option<Self> {
        let data: Value = match metadata {
            Some(text) => serde_json::from_str(text).ok()?,
            None => json!({"schemaVersion":1}),
        };
        if data["schemaVersion"] != 1 || data.get(key(!simulator)).is_some() {
            return None;
        }
        let id = match &data[key(simulator)] {
            Value::Null => None,
            Value::String(id) if valid(id) => Some(id.clone()),
            _ => return None,
        };
        Some(if simulator {
            Self::Simulator(id)
        } else {
            Self::Display(id)
        })
    }

    fn id(&self) -> &Option<String> {
        match self {
            Self::Display(id) | Self::Simulator(id) => id,
        }
    }

    fn changed(metadata: Option<&str>, simulator: bool, current: &Option<String>) -> Option<Self> {
        Self::read(metadata, simulator).filter(|next| next.id() != current)
    }
}

fn valid(id: &str) -> bool {
    !id.is_empty()
        && id.trim() == id
        && !id.contains(char::is_control)
        && !id.contains(['\u{2028}', '\u{2029}'])
}

fn key(simulator: bool) -> &'static str {
    if simulator {
        "udid"
    } else {
        "preferredDisplayId"
    }
}

pub(super) fn initial(metadata: Option<&str>, simulator: bool) -> Option<String> {
    Choice::read(metadata, simulator)?.id().clone()
}

fn event(id: Option<&str>, simulator: bool) -> ScreenEvent {
    let mut data = json!({"schemaVersion":1});
    if let Some(id) = id {
        data[key(simulator)] = json!(id);
    }
    ScreenEvent::Metadata(data.to_string())
}

impl ScreenPane {
    pub fn apply_metadata(&mut self, metadata: Option<&str>, cx: &mut Context<Self>) {
        match Choice::changed(metadata, self.simulator, &self.preferred) {
            Some(Choice::Display(seed)) => {
                self.preferred = seed;
                if let Some(request) = &mut self.display_request {
                    request.publish = false;
                }
            }
            Some(Choice::Simulator(id)) => self.show_device(id, cx),
            None => return,
        }
        cx.notify();
    }

    pub(super) fn choose(&mut self, id: Option<String>, cx: &mut Context<Self>) {
        self.menu = None;
        if self.simulator {
            if self.preferred != id {
                self.show_device(id, cx);
                cx.emit(event(self.preferred.as_deref(), true));
            }
        } else if let Some(id) = id
            && self.view.can_switch_to(&id)
            && self.visible
        {
            self.release(cx);
            self.resolution.pause();
            let request = DisplayRequest::new(id);
            if self.try_send(Command::Switch(request.id.clone())) {
                self.dismissed_switch = false;
                self.display_request = Some(request);
            }
        }
        cx.notify();
    }

    fn show_device(&mut self, id: Option<String>, cx: &mut Context<Self>) {
        self.disconnect(cx);
        self.menu = None;
        self.alert = None;
        self.sim.settings = None;
        self.preferred = id;
        self.sync_device(cx);
        if self.preferred.is_some() && self.sim.list.is_some() && self.device().is_none() {
            self.refresh(cx);
        }
    }

    pub(super) fn observe_display(&mut self, next: &Snapshot, cx: &mut Context<Self>) {
        if self.simulator {
            return;
        }
        if self.view.live()
            && (next.selected != self.view.selected || next.connected_at != self.view.connected_at)
        {
            self.release(cx);
            self.menu = None;
            self.settings = None;
        }
        if let Some(request) = next.take_confirmation(&self.view, &mut self.display_request) {
            let id = request.id.as_ref();
            if let Some(machine) = &next.machine {
                machine.remember(preferences::Change::Display(id.to_owned()));
            }
            if request.publish && self.preferred.as_deref() != Some(id) {
                self.preferred = Some(id.to_owned());
                cx.emit(event(Some(id), false));
            }
        }
    }

    pub(super) fn switching_display(&self) -> bool {
        self.view.pending().is_some()
            || self
                .display_request
                .as_ref()
                .is_some_and(|request| !self.view.has_request(request))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_only_the_expected_version_and_pane_kind() {
        let sim = Some(r#"{"schemaVersion":1,"udid":"ABC"}"#);
        assert_eq!(initial(sim, true).as_deref(), Some("ABC"));
        assert_eq!(initial(sim, false), None);
        let display = Some(r#"{"schemaVersion":1,"preferredDisplayId":"vnc:desktop"}"#);
        assert_eq!(initial(display, false).as_deref(), Some("vnc:desktop"));
        assert_eq!(initial(display, true), None);
        for data in [
            None,
            Some("broken"),
            Some(r#"{"schemaVersion":2,"udid":"ABC"}"#),
            Some(r#"{"schemaVersion":1,"udid":""}"#),
        ] {
            assert_eq!(initial(data, true), None);
        }
    }

    #[test]
    fn incoming_choices_distinguish_clears_from_replays_and_invalid_updates() {
        let selected = Some("A".to_owned());
        let changed = |metadata| Choice::changed(metadata, true, &selected);
        for raw in [
            "invalid",
            r#"{"schemaVersion":2,"udid":"B"}"#,
            r#"{"schemaVersion":1,"preferredDisplayId":"main"}"#,
            r#"{"schemaVersion":1,"udid":1}"#,
            r#"{"schemaVersion":1,"udid":"B\nC"}"#,
            r#"{"udid":"A","schemaVersion":1}"#,
        ] {
            assert_eq!(changed(Some(raw)), None);
        }
        for clear in [
            None,
            Some(r#"{"schemaVersion":1}"#),
            Some(r#"{"schemaVersion":1,"udid":null}"#),
        ] {
            assert_eq!(changed(clear), Some(Choice::Simulator(None)));
        }
        assert_eq!(
            changed(Some(r#"{"schemaVersion":1,"udid":"B"}"#)),
            Some(Choice::Simulator(Some("B".into())))
        );
        assert_eq!(
            Choice::changed(
                Some(r#"{"schemaVersion":1,"preferredDisplayId":"right"}"#),
                false,
                &selected
            ),
            Some(Choice::Display(Some("right".into())))
        );
    }

    #[test]
    fn local_edits_only_persist_the_pane_choice_and_never_replay_it() {
        for (simulator, id, expected) in [
            (true, Some("B"), json!({"schemaVersion":1,"udid":"B"})),
            (true, None, json!({"schemaVersion":1})),
            (
                false,
                Some("left"),
                json!({"schemaVersion":1,"preferredDisplayId":"left"}),
            ),
        ] {
            let ScreenEvent::Metadata(text) = event(id, simulator) else {
                panic!()
            };
            assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), expected);
            assert!(Choice::changed(Some(&text), simulator, &id.map(String::from)).is_none());
        }
    }
}
