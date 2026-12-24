use crate::{ScreenEvent, ScreenPane};
use desktop_ui::run;
use gpui::{Context, Entity, ScrollHandle, Task};
use gpui_component::input::InputState;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashMap, sync::Arc, time::Duration};
mod actions;
use actions::Change;
mod canvas;
mod catalog;
mod chooser;
mod commands;
pub(crate) use commands::install_shortcuts;
pub use commands::{SimulatorCommand, SimulatorCommandItem};
mod controls;
mod manager;
mod motion;
mod rotation;
mod screenshot;
mod touch;
use catalog::{Device, List};
use manager::Sheet;
mod chrome;
mod fold;
mod hardware;
pub(crate) use canvas::{DeviceCanvas, Scene};
use chrome::{Face, Profile};

const ORIENTATIONS: [&str; 4] = [
    "portrait",
    "landscapeRight",
    "portraitUpsideDown",
    "landscapeLeft",
];
#[derive(Clone, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceState {
    orientation: String,
    display: Option<String>,
    pub can_rotate: bool,
    pub postures: Vec<String>,
    pub posture: Option<String>,
    screen_turns: Option<i32>,
    #[serde(default)]
    mountings: HashMap<String, i32>,
}
impl DeviceState {
    fn held(&self) -> usize {
        if !self.can_rotate {
            return 0;
        }
        ORIENTATIONS
            .iter()
            .position(|&v| v == self.orientation)
            .unwrap_or_default()
    }
    fn mount(&self, name: &str) -> u8 {
        self.mountings
            .get(name)
            .copied()
            .unwrap_or_default()
            .rem_euclid(4) as u8
    }
    pub fn turns(&self) -> u8 {
        let mount = self
            .screen_turns
            .map(|n| n.rem_euclid(4) as u8)
            .unwrap_or_else(|| self.mount(self.display.as_deref().unwrap_or("primary")));
        (self.held() as u8 + mount) % 4
    }
    pub fn rotate(&self, right: bool) -> Value {
        let next = (self.held() + if right { 1 } else { 3 }) % 4;
        json!({"rotate":{"_0":ORIENTATIONS[next]}})
    }
}

#[derive(Default)]
pub struct Simulator {
    pub(crate) touch: touch::Touch,
    motion: motion::Motion,
    rotation: rotation::Rotation,
    profile: Option<Profile>,
    hardware: hardware::Hardware,
    face: Option<Arc<Face>>,
    pose: Option<(String, u8)>,
    turning: Option<Task<()>>,
    kind_id: Option<String>,
    load_detail: Option<Task<()>>,
    pub list: Option<List>,
    pub error: Option<String>,
    pending: HashMap<String, Change>,
    awaiting_refresh: Vec<String>,
    pub poll: Option<Task<()>>,
    capturing: bool,
    sheet: Option<Sheet>,
    creating: bool,
    cursor: usize,
    scroll: ScrollHandle,
    pub settings: Option<settings::Settings>,
    search: Option<Entity<InputState>>,
}

impl Simulator {
    pub(crate) fn pointer_busy(&self) -> bool {
        self.hardware.held() || self.touch.active()
    }

    pub fn clear_motion(&mut self) {
        self.hardware = Default::default();
        self.motion = Default::default();
        self.rotation = Default::default();
    }

    pub fn modal(&self) -> bool {
        self.sheet.is_some()
    }

    fn activity(&self, id: &str) -> Option<&'static str> {
        self.pending
            .get(id)
            .filter(|change| change.interrupts_stream())
            .map(Change::status)
    }
}

impl ScreenPane {
    pub(crate) fn device(&self) -> Option<&Device> {
        self.sim.list.as_ref()?.get(self.preferred.as_deref()?)
    }

    fn activity(&self) -> Option<&'static str> {
        self.sim.activity(self.preferred.as_deref()?)
    }

    pub(crate) fn refresh(&mut self, cx: &mut Context<Self>) {
        if !self.visible {
            return;
        }
        let client = self.client.clone();
        self.sim.poll = Some(run(
            cx,
            async move {
                let mut list: List = client.get("/v1/simulators").await?;
                list.sort();
                Ok(list)
            },
            |pane, result, cx| {
                match result {
                    Ok(list) => {
                        pane.sim.finish_refresh();
                        pane.sim.list = Some(list);
                        pane.sim.error = None;
                        pane.sync_device(cx);
                    }
                    Err(error) => pane.sim.error = Some(message(&error)),
                }
                let busy = pane
                    .device()
                    .is_some_and(|d| !d.running() && d.state != "Shutdown");
                pane.sim.poll = Some(cx.spawn(async move |weak, cx| {
                    cx.background_executor()
                        .timer(Duration::from_secs(if busy { 1 } else { 6 }))
                        .await;
                    let _ = weak.update(cx, |pane, cx| pane.refresh(cx));
                }));
            },
        ));
    }

    pub(crate) fn observe_device(
        &mut self,
        next: &crate::session::Snapshot,
        cx: &mut Context<Self>,
    ) {
        if !next.live() || self.view.connected_at != next.connected_at {
            self.sim.clear_motion();
            self.clear_input();
            return;
        }
        if self.view.device.turns() != next.device.turns()
            || self.view.device.display != next.device.display
            || self.view.device.posture != next.device.posture
        {
            self.release_hardware();
            self.release_pointer();
            self.sim.hardware = Default::default();
        }
        self.observe_posture(next);
        self.observe_rotation(next, cx);
    }

    pub(crate) fn prepare_face(&mut self, cx: &mut Context<Self>) {
        let state = &self.view.device;
        let Some(face) = self.sim.profile.as_ref().and_then(|p| p.current(state)) else {
            return;
        };
        let pose = (face.name.clone(), state.turns());
        if self.sim.pose.as_ref() == Some(&pose) {
            return;
        }
        self.sim.pose = Some(pose.clone());
        self.sim.face = None;
        self.sim.turning = None;
        let face = face.clone();
        if pose.1 == 0 {
            self.sim.face = Some(face);
            return;
        }
        self.sim.turning = Some(cx.spawn(async move |weak, cx| {
            let turned = cx
                .background_executor()
                .spawn(async move { face.turned(pose.1) })
                .await;
            let _ = weak.update(cx, |pane, cx| {
                pane.sim.face = Some(turned);
                cx.notify();
            });
        }));
    }

    pub(crate) fn sync_device(&mut self, cx: &mut Context<Self>) {
        let kind = self.device().map(|d| d.device_type.identifier.clone());
        if kind != self.sim.kind_id {
            self.sim.kind_id = kind.clone();
            self.sim.load_detail = None;
            self.sim.profile = None;
            self.sim.pose = None;
            self.sim.face = None;
            self.sim.turning = None;
        }
        let title = self.device().map_or("Simulator", |d| &d.name).to_owned();
        if title != self.title {
            self.title = title.clone();
            cx.emit(ScreenEvent::Title(title));
        }
        if !self.visible {
            return;
        }
        if self.sim.profile.is_none() && self.sim.load_detail.is_none() {
            self.sim.load_detail = kind.map(|id| {
                run(
                    cx,
                    Profile::load(self.client.clone(), id),
                    |pane, result, cx| {
                        pane.sim.load_detail = None;
                        pane.sim.profile = result.ok();
                        pane.prepare_face(cx);
                    },
                )
            });
        }
        self.prepare_face(cx);
        if self.device().is_some_and(Device::running) && self.activity().is_none() {
            if self.link.is_none()
                || matches!(self.view.phase, crate::session::Phase::WaitingForSimulator)
            {
                self.connect(false, cx);
            }
        } else {
            self.disconnect(cx);
            self.sim.settings = None;
            if self.device().is_none() || self.menu == Some("Settings") {
                self.menu = None;
            }
        }
    }
}
fn message(error: &anyhow::Error) -> String {
    if let Some(server) = error.downcast_ref::<desktop_core::ServerError>() {
        if !server.message.is_empty() {
            return server.message.clone();
        }
        if server.status.as_u16() == 501 {
            return "Simulators need Xcode and the Codevisor app on this Mac.".into();
        }
    }
    error.to_string()
}

mod settings;
mod view;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotation_preserves_display_mount_and_hardware_orientation() {
        let state: DeviceState = serde_json::from_value(
            json!({"orientation":"landscapeRight","canRotate":true,"postures":[],"screenTurns":-1}),
        )
        .unwrap();
        assert_eq!(state.turns(), 0);
        assert_eq!(state.rotate(false), json!({"rotate":{"_0":"portrait"}}));
        assert_eq!(
            state.rotate(true),
            json!({"rotate":{"_0":"portraitUpsideDown"}})
        );
        let fixed: DeviceState = serde_json::from_value(json!({
            "orientation":"landscapeRight","canRotate":false,"postures":[],"screenTurns":-1
        }))
        .unwrap();
        assert_eq!(fixed.turns(), 3);
    }
}
