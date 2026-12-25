#![forbid(unsafe_code)]
mod api;
mod audio;
mod clipboard;
mod cursor;
mod desktop_preview;
mod display;
mod input;
mod link;
mod metadata;
mod metrics;
mod native;
mod picture;
mod preferences;
mod preview;
pub use desktop_preview::DesktopPreview;
pub use preferences::reset_local;
pub use preview::{ComputerPreview, ComputerPreviewEvent};
mod resolution;
mod selection;
mod session;
mod setup;
mod simulator;
pub use simulator::{SimulatorCommand, SimulatorCommandItem};
mod surface;
mod view;
mod viewer;
mod vnc;

use api::Identity;
use desktop_core::Client;
use gpui::{App, Context, EventEmitter, FocusHandle, Focusable, Subscription, Window};
use link::Link;
use session::Snapshot;
use std::sync::Arc;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScreenEvent {
    Title(String),
    Metadata(String),
    Setup { command: Option<String> },
    Close,
}

pub struct ScreenPane {
    client: Client,
    identity: Identity,
    simulator: bool,
    visible: bool,
    preferred: Option<String>,
    display_request: Option<selection::DisplayRequest>,
    title: String,
    sim: simulator::Simulator,
    view: Snapshot,
    arrived: std::cell::Cell<Option<std::time::Instant>>,
    link: Option<Link>,
    focus: FocusHandle,
    control: bool,
    buttons: u8,
    pointer: input::Pointer,
    local_cursor: desktop_ui::pointer::PointerCursor,
    capture: input::Control,
    shared_clipboard: Option<viewer::SharedClipboard>,
    keyboard: input::Keyboard,
    composition: input::Composition,
    scroll: input::Scroll,
    settings: Option<viewer::Draft>,
    local_screenshots: bool,
    dismissed_switch: bool,
    _keys: Subscription,
    menu: Option<&'static str>,
    alert: Option<String>,
    resolution: resolution::Resolution,
}

impl EventEmitter<ScreenEvent> for ScreenPane {}
impl Focusable for ScreenPane {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        self.simulator_input()
            .map(|input| input.focus_handle(cx))
            .unwrap_or_else(|| self.focus.clone())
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
        cx.on_blur(&focus, window, |pane, _, cx| pane.lose_focus(cx))
            .detach();
        cx.observe_window_activation(window, |pane, w, cx| {
            if !w.is_window_active() {
                pane.lose_focus(cx)
            }
        })
        .detach();
        cx.on_release(|pane, cx| pane.disconnect(cx)).detach();
        let mut pane = Self {
            client,
            identity: Identity::new(&pane_id),
            simulator,
            visible: true,
            preferred: metadata::initial(metadata.as_deref(), simulator),
            display_request: None,
            title: if simulator {
                "Simulator"
            } else {
                "Screen Sharing"
            }
            .into(),
            sim: Default::default(),
            view: Default::default(),
            arrived: Default::default(),
            link: None,
            _keys: Self::intercept(focus.clone(), cx),
            focus,
            control: true,
            buttons: 0,
            pointer: input::Pointer { x: 0., y: 0. },
            local_cursor: Default::default(),
            capture: Default::default(),
            shared_clipboard: None,
            keyboard: Default::default(),
            composition: Default::default(),
            scroll: Default::default(),
            settings: None,
            local_screenshots: true,
            dismissed_switch: false,
            menu: None,
            alert: None,
            resolution: Default::default(),
        };
        if simulator {
            simulator::install_shortcuts(cx);
            pane.init_search(window, cx);
            pane.refresh(cx);
        } else {
            if pane.client.is_remote() {
                desktop_preview::track(cx);
            }
            pane.connect(false, cx);
        }
        pane
    }

    pub fn set_visible(&mut self, visible: bool, cx: &mut Context<Self>) {
        if visible == self.visible {
            return;
        }
        self.visible = visible;
        if !visible {
            self.disconnect(cx);
            self.sim.poll = None;
            self.menu = None;
        } else if self.simulator {
            self.refresh(cx);
        } else {
            self.connect(false, cx);
        }
        cx.notify();
    }

    fn receive(&mut self, next: Snapshot, cx: &mut Context<Self>) {
        if let Some(machine) = &next.machine
            && self
                .view
                .machine
                .as_ref()
                .is_none_or(|old| !Arc::ptr_eq(old, machine))
        {
            self.control = !machine.saved.view_only;
            self.local_screenshots = !machine.saved.forward_screenshots;
            self.resolution.enabled = machine.saved.dynamic_resolution;
        }
        self.observe_display(&next, cx);
        if self.simulator {
            self.observe_device(&next, cx);
        } else if !next.live() {
            self.menu = None;
            self.settings = None;
        }
        self.accept_control(&next);
        self.observe_sharing(&next);
        self.receive_clipboard(&next, cx);
        if !next.live() || next.selected != self.view.selected {
            self.resolution.reset();
        } else if !next.resizable {
            self.resolution.pause();
        }
        let changed = self.simulator && self.view.device != next.device;
        self.replace(next, cx);
        if changed {
            self.prepare_face(cx);
        }
        cx.notify();
    }

    fn replace(&mut self, next: Snapshot, cx: &mut App) {
        if let Some(image) = self.view.cursor.replaced(&next.cursor) {
            self.local_cursor.clear();
            cx.drop_image(image, None);
        }
        if let (Some(old), Some(new)) = (&self.view.picture, &next.picture)
            && Arc::ptr_eq(old, new)
        {
            self.view = next;
            return;
        }
        if next.painted.is_some() && next.picture.is_some() {
            self.arrived.set(Some(std::time::Instant::now()));
        }
        if let Some(old) = &self.view.picture {
            old.release_replaced(next.picture.as_deref(), cx);
        }
        self.view = next;
    }

    fn disconnect(&mut self, cx: &mut App) {
        self.stop_sharing();
        self.suspend_input();
        self.drop_control();
        self.link = None;
        self.display_request = None;
        self.sim.clear_motion();
        self.settings = None;
        self.resolution.reset();
        self.replace(Snapshot::default(), cx);
    }

    fn remember(&self, change: preferences::Change) {
        if let Some(machine) = &self.view.machine {
            machine.remember(change);
        }
    }
}
