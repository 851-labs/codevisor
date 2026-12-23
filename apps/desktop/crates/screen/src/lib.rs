//! Codevisor desktop screen sharing and Apple simulator viewer.
#![forbid(unsafe_code)]
mod api;
mod clipboard;
mod input;
mod native;
mod session;
mod simulator;
mod surface;
mod view;
mod vnc;

use api::{Host, Identity};
use desktop_core::Client;
use gpui::{
    App, ClipboardItem, Context, EventEmitter, FocusHandle, Focusable, Task, Window, prelude::*,
};
use gpui_component::input::{InputEvent, InputState};
use serde_json::{Value, json};
use session::{Access, Command, Snapshot};
use std::{collections::HashMap, sync::Arc};
use tokio::sync::{mpsc, watch};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScreenEvent {
    Title(String),
    Metadata(String),
    Close,
}

pub struct ScreenPane {
    client: Client,
    identity: Identity,
    simulator: bool,
    visible: bool,
    preferred: Option<String>,
    title: String,
    sim: simulator::Simulator,
    view: Snapshot,
    link: Option<Link>,
    focus: FocusHandle,
    control: bool,
    buttons: u8,
    pointer: input::Pointer,
    modifiers: u8,
    keys: HashMap<String, input::Key>,
    pinching: bool,
    menu: Option<&'static str>,
    alert: Option<String>,
    dynamic: bool,
    resize: Option<Task<()>>,
    last_size: Option<(u16, u16)>,
}
struct Link {
    tx: mpsc::Sender<Command>,
    _task: Task<()>,
}

impl EventEmitter<ScreenEvent> for ScreenPane {}
impl Focusable for ScreenPane {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl ScreenPane {
    pub fn new(
        client: Client,
        pane_id: String,
        simulator: bool,
        metadata: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let focus = cx.focus_handle();
        cx.on_blur(&focus, window, |pane, _, cx| pane.release(cx))
            .detach();
        cx.observe_window_activation(window, |pane, w, cx| {
            if !w.is_window_active() {
                pane.release(cx)
            }
        })
        .detach();
        cx.on_release(|pane, cx| pane.disconnect(cx)).detach();
        let mut pane = Self {
            client,
            identity: Identity::new(&pane_id),
            simulator,
            visible: true,
            preferred: selection(metadata.as_deref(), simulator),
            title: if simulator {
                "Simulator"
            } else {
                "Screen Sharing"
            }
            .into(),
            sim: Default::default(),
            view: Default::default(),
            link: None,
            focus,
            control: true,
            buttons: 0,
            pointer: input::Pointer { x: 0., y: 0. },
            modifiers: 0,
            keys: HashMap::new(),
            pinching: false,
            menu: None,
            alert: None,
            dynamic: false,
            resize: None,
            last_size: None,
        };
        if simulator {
            pane.field("Search simulators", "", window, cx);
            pane.refresh(cx);
        } else {
            pane.connect(false, cx);
        }
        pane
    }

    /// Call when a retained pane leaves or returns to the screen. Hiding
    /// releases input, the media connection and polling, keeping the selection.
    pub fn set_visible(&mut self, visible: bool, cx: &mut Context<Self>) {
        if visible == self.visible {
            return;
        }
        self.visible = visible;
        if !visible {
            self.release(cx);
            self.disconnect(cx);
            if self.sim.poll.take().is_some() {
                self.sim.busy = None;
            }
        } else if self.simulator {
            if self.sim.busy.is_none() {
                self.refresh(cx);
            }
        } else {
            self.connect(false, cx);
        }
        cx.notify();
    }

    fn field(
        &mut self,
        label: &'static str,
        value: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let input = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder(label)
                .default_value(value.to_owned())
        });
        cx.subscribe(&input, |_, _, event, cx| {
            if matches!(event, InputEvent::Change) {
                cx.notify()
            }
        })
        .detach();
        self.sim.field = Some(input);
    }

    fn connect(&mut self, open: bool, cx: &mut Context<Self>) {
        self.disconnect(cx);
        if !self.visible {
            return;
        }
        let target = if self.simulator {
            self.preferred.as_ref().map(|id| format!("simulator:{id}"))
        } else {
            None
        };
        if self.simulator && target.is_none() {
            return;
        }
        let host = Host {
            client: self.client.clone(),
            identity: self.identity.clone(),
            target,
        };
        let preferred = if self.simulator {
            None
        } else {
            self.preferred.clone()
        };
        let (tx, rx) = mpsc::channel(256);
        let (updates, mut stream) = watch::channel(Snapshot::default());
        desktop_core::spawn(session::run(host, preferred, open, rx, updates));
        let task = cx.spawn(async move |weak, cx| {
            while stream.changed().await.is_ok() {
                let next = stream.borrow_and_update().clone();
                if weak.update(cx, |pane, cx| pane.receive(next, cx)).is_err() {
                    break;
                }
            }
        });
        self.link = Some(Link { tx, _task: task });
        cx.notify();
    }

    fn receive(&mut self, next: Snapshot, cx: &mut Context<Self>) {
        if !self.simulator && next.live() && next.selected != self.view.selected && self.view.live()
        {
            self.persist(next.selected.clone(), cx);
        }
        if let Some(text) = &next.clipboard
            && self
                .view
                .clipboard
                .as_ref()
                .is_none_or(|old| !Arc::ptr_eq(old, text))
        {
            cx.write_to_clipboard(ClipboardItem::new_string(text.as_ref().clone()));
        }
        if !next.live() || next.access != Access::Granted && !self.simulator {
            self.buttons = 0;
            self.keys.clear();
            self.modifiers = 0;
        }
        if !next.live() {
            self.last_size = None;
        }
        self.replace(next, cx);
        cx.notify();
    }

    fn replace(&mut self, next: Snapshot, cx: &mut App) {
        if let Some(old) = self.view.picture.take() {
            for image in &old.stripes {
                if !next
                    .picture
                    .as_ref()
                    .is_some_and(|p| p.stripes.iter().any(|i| Arc::ptr_eq(i, image)))
                {
                    cx.drop_image(image.clone(), None);
                }
            }
        }
        self.view = next;
    }

    fn disconnect(&mut self, cx: &mut App) {
        self.link = None;
        self.resize = None;
        self.last_size = None;
        self.keys.clear();
        self.buttons = 0;
        self.modifiers = 0;
        self.replace(Snapshot::default(), cx);
    }

    fn send(&self, cmd: Command) {
        if let Some(link) = &self.link {
            // Keep space for key/button releases even when a high-rate mouse
            // produces more motion than the network can deliver.
            if link.tx.capacity() < 64
                && (matches!(
                    &cmd,
                    Command::Input(input::Input::Move(..) | input::Input::Scroll(..))
                ) || matches!(&cmd, Command::Simulator(value) if value["touch"]["phase"]=="moved"))
            {
                return;
            }
            let _ = link.tx.try_send(cmd);
        }
    }

    fn choose(&mut self, id: Option<String>, cx: &mut Context<Self>) {
        self.menu = None;
        if !self.simulator && self.view.provider == "v2" && self.view.live() {
            if let Some(id) = id {
                self.send(Command::Switch(id));
            }
        } else {
            self.disconnect(cx);
            self.persist(id, cx);
            if self.simulator {
                self.sim.settings = None;
                self.sync_device(cx);
            } else {
                self.connect(false, cx);
            }
        }
        cx.notify();
    }

    fn persist(&mut self, id: Option<String>, cx: &mut Context<Self>) {
        if self.preferred == id {
            return;
        }
        self.preferred = id;
        let mut data = json!({"schemaVersion":1});
        if let Some(id) = &self.preferred {
            data[selection_key(self.simulator)] = json!(id);
        }
        cx.emit(ScreenEvent::Metadata(data.to_string()));
    }
}

fn selection_key(simulator: bool) -> &'static str {
    if simulator {
        "udid"
    } else {
        "preferredDisplayId"
    }
}
fn selection(metadata: Option<&str>, simulator: bool) -> Option<String> {
    let data: Value = serde_json::from_str(metadata?).ok()?;
    if data["schemaVersion"] != 1 {
        return None;
    }
    data[selection_key(simulator)]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(String::from)
}

#[cfg(test)]
mod tests {
    use super::selection;

    #[test]
    fn restores_only_the_expected_version_and_pane_kind() {
        let sim = Some(r#"{"schemaVersion":1,"udid":"ABC"}"#);
        assert_eq!(selection(sim, true).as_deref(), Some("ABC"));
        assert_eq!(selection(sim, false), None);
        let display = Some(r#"{"schemaVersion":1,"preferredDisplayId":"vnc:desktop"}"#);
        assert_eq!(selection(display, false).as_deref(), Some("vnc:desktop"));
        assert_eq!(selection(display, true), None);
        for data in [
            None,
            Some("broken"),
            Some(r#"{"schemaVersion":2,"udid":"ABC"}"#),
            Some(r#"{"schemaVersion":1,"udid":""}"#),
        ] {
            assert_eq!(selection(data, true), None);
        }
    }
}
