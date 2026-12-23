use crate::{ScreenEvent, ScreenPane, session::Command};
use desktop_ui::run;
use gpui::{Context, Entity, Task};
use gpui_component::input::InputState;
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;

const ORIENTATIONS: [&str; 4] = [
    "portrait",
    "landscapeRight",
    "portraitUpsideDown",
    "landscapeLeft",
];
#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceState {
    orientation: String,
    display: Option<String>,
    pub can_rotate: bool,
    pub postures: Vec<String>,
    pub posture: Option<String>,
    screen_turns: Option<i32>,
}
impl DeviceState {
    fn held(&self) -> usize {
        ORIENTATIONS
            .iter()
            .position(|&v| v == self.orientation)
            .unwrap_or_default()
    }
    pub fn turns(&self) -> u8 {
        (self.held() as i32 + self.screen_turns.unwrap_or_default().rem_euclid(4)).rem_euclid(4)
            as u8
    }
    pub fn rotate(&self, right: bool) -> Value {
        json!({"rotate":{"_0":ORIENTATIONS[(self.held()+if right{1}else{3})%4]}})
    }
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Kind {
    pub identifier: String,
    pub name: String,
    pub product_family: String,
}
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Runtime {
    pub identifier: String,
    pub name: String,
    #[serde(default)]
    pub device_type_identifiers: Vec<String>,
}
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub udid: String,
    pub name: String,
    pub state: String,
    pub runtime: Runtime,
    pub device_type: Kind,
}
impl Device {
    pub fn running(&self) -> bool {
        self.state == "Booted"
    }
    pub fn matches(&self, q: &str) -> bool {
        let words = format!(
            "{} {} {}",
            self.name, self.runtime.name, self.device_type.name
        )
        .to_lowercase();
        q.to_lowercase()
            .split_whitespace()
            .all(|word| words.contains(word))
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct List {
    pub devices: Vec<Device>,
    pub device_types: Vec<Kind>,
    pub runtimes: Vec<Runtime>,
}
#[derive(Deserialize)]
struct DeviceType {
    displays: Vec<Screen>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Screen {
    name: String,
    width: f32,
    height: f32,
    scale: f32,
    corner_radii: Vec<f32>,
}
impl DeviceType {
    fn radius(&self, name: Option<&str>) -> Option<f32> {
        let display = self
            .displays
            .iter()
            .find(|d| Some(d.name.as_str()) == name)
            .or_else(|| self.displays.first())?;
        let side = display.width.min(display.height);
        if side <= 0. || display.scale <= 0. {
            return None;
        }
        let radius = display.corner_radii.iter().copied().fold(0f32, f32::max);
        Some((radius * display.scale / side).clamp(0., 0.5))
    }
}
#[derive(Default)]
pub struct Simulator {
    detail: Option<DeviceType>,
    kind_id: Option<String>,
    load_detail: Option<Task<()>>,
    pub list: Option<List>,
    pub error: Option<String>,
    pub busy: Option<String>,
    pub poll: Option<Task<()>>,
    pub operation: Option<Task<()>>,
    pub settings: Option<Value>,
    pub field: Option<Entity<InputState>>,
    pub kind: String,
    pub runtime: String,
}

impl ScreenPane {
    pub(crate) fn device(&self) -> Option<&Device> {
        self.sim
            .list
            .as_ref()?
            .devices
            .iter()
            .find(|d| Some(&d.udid) == self.preferred.as_ref())
    }
    pub(crate) fn refresh(&mut self, cx: &mut Context<Self>) {
        if !self.visible {
            self.sim.busy = None;
            return;
        }
        let client = self.client.clone();
        self.sim.poll = Some(run(
            cx,
            async move {
                let mut list: List = client.get("/v1/simulators").await?;
                let order = ["iPhone", "iPad", "Apple Watch", "Apple TV", "Apple Vision"];
                list.devices.sort_by_key(|d| {
                    order
                        .iter()
                        .position(|&f| f == d.device_type.product_family)
                        .unwrap_or(order.len())
                });
                Ok(list)
            },
            |pane, result, cx| {
                pane.sim.busy = None;
                match result {
                    Ok(list) => {
                        pane.sim.list = Some(list);
                        pane.sim.error = None;
                        if pane.preferred.is_some() && pane.device().is_none() {
                            pane.choose(None, cx);
                        }
                        pane.sync_device(cx);
                    }
                    Err(error) => pane.sim.error = Some(error.to_string()),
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
    pub(crate) fn corner_radius(&self) -> f32 {
        self.sim
            .detail
            .as_ref()
            .and_then(|d| d.radius(self.view.device.display.as_deref()))
            .unwrap_or(0.)
    }
    pub(crate) fn sync_device(&mut self, cx: &mut Context<Self>) {
        let kind = self.device().map(|d| d.device_type.identifier.clone());
        if kind != self.sim.kind_id {
            self.sim.kind_id = kind.clone();
            self.sim.detail = None;
            self.sim.load_detail = kind.map(|id| {
                let client = self.client.clone();
                let path = format!(
                    "/v1/simulators/device-type?identifier={}",
                    desktop_core::segment(&id)
                );
                run(
                    cx,
                    async move { client.get::<DeviceType>(&path).await },
                    |pane, result, _| pane.sim.detail = result.ok(),
                )
            });
        }
        let title = self.device().map_or("Simulator", |d| &d.name).to_owned();
        if title != self.title {
            self.title = title.clone();
            cx.emit(ScreenEvent::Title(title));
        }
        if self.device().is_some_and(Device::running) {
            if self.link.is_none() {
                self.connect(false, cx);
            }
        } else {
            self.disconnect(cx);
            self.sim.settings = None;
        }
    }
    pub(crate) fn perform(
        &mut self,
        path: &'static str,
        body: Value,
        status: &'static str,
        cx: &mut Context<Self>,
    ) {
        if self.sim.busy.is_some() {
            return;
        }
        self.menu = None;
        self.sim.poll = None;
        self.sim.busy = Some(status.into());
        if path.ends_with("/action") {
            self.disconnect(cx);
        }
        let client = self.client.clone();
        self.sim.operation = Some(run(
            cx,
            async move { client.post::<Value>(path, &body).await },
            move |pane, result, cx| {
                match result {
                    Err(e) => pane.alert = Some(e.to_string()),
                    Ok(v) if path.ends_with("/settings") => {
                        pane.sim.settings = Some(v);
                        pane.menu = Some("Settings");
                    }
                    Ok(v) => {
                        if let Some(udid) = v["udid"].as_str() {
                            pane.choose(Some(udid.into()), cx);
                        }
                    }
                }
                pane.refresh(cx);
            },
        ));
        cx.notify();
    }
    pub(crate) fn action(&mut self, action: &str, cx: &mut Context<Self>) {
        let status = match action {
            "boot" => "Starting…",
            "shutdown" => "Shutting Down…",
            "restart" => "Restarting…",
            _ => "Deleting…",
        };
        self.perform(
            "/v1/simulators/devices/action",
            json!({"udid":self.preferred,"action":action}),
            status,
            cx,
        );
    }
    pub(crate) fn press(&self, name: &'static str, cx: &mut Context<Self>) {
        let Some(link) = &self.link else { return };
        let tx = link.tx.clone();
        let button =
            move |down: bool| Command::Simulator(json!({"button":{"name":name,"down":down}}));
        if tx.try_send(button(true)).is_ok() {
            cx.spawn(async move |_, cx| {
                cx.background_executor()
                    .timer(Duration::from_millis(100))
                    .await;
                let _ = tx.send(button(false)).await;
            })
            .detach();
        }
    }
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
    }
    #[test]
    fn corner_geometry_follows_active_display_and_scale() {
        let detail: DeviceType = serde_json::from_value(json!({"displays":[
            {"name":"primary","width":1200,"height":2700,"scale":3,"cornerRadii":[40,32]},
            {"name":"inside","width":1800,"height":1500,"scale":2,"cornerRadii":[]}
        ]}))
        .unwrap();
        assert_eq!(detail.radius(None), Some(0.1));
        assert_eq!(detail.radius(Some("inside")), Some(0.));
    }
}
