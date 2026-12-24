use super::{Device, Simulator};
use crate::{
    ScreenPane,
    session::{Command, Snapshot},
};
use gpui::{App, Context, Global, KeyBinding, KeyContext, KeybindingKeystroke, Keystroke, Window};
use gpui_kit_assets::IconName;

#[derive(gpui::Action, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[action(namespace = desktop_screen, no_json)]
pub enum SimulatorCommand {
    Home,
    ToggleSoftwareKeyboard,
    SaveScreenshot,
    RotateLeft,
    RotateRight,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SimulatorCommandItem {
    pub command: SimulatorCommand,
    pub title: &'static str,
    pub icon: IconName,
    pub shortcut: KeybindingKeystroke,
    pub enabled: bool,
    pub separator_before: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum DeviceRequest {
    Press(&'static str),
    Screenshot,
    Rotate { clockwise: bool },
}

impl ScreenPane {
    pub fn simulator_commands(&self) -> Vec<SimulatorCommandItem> {
        self.device_controls()
            .map_or_else(Vec::new, |controls| controls.items().collect())
    }

    pub fn perform_simulator_command(
        &mut self,
        command: SimulatorCommand,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(request) = self
            .device_controls()
            .and_then(|controls| controls.request(command))
        else {
            return false;
        };
        match request {
            DeviceRequest::Press(name) => self.press(name, cx),
            DeviceRequest::Screenshot => {
                self.screenshot(cx);
                true
            }
            DeviceRequest::Rotate { clockwise } => {
                self.try_send(Command::Simulator(self.view.device.rotate(clockwise)))
            }
        }
    }

    pub(crate) fn on_simulator_command(
        &mut self,
        command: &SimulatorCommand,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.perform_simulator_command(*command, cx) {
            cx.propagate();
        }
    }

    pub(crate) fn simulator_key_context(&self) -> Option<KeyContext> {
        self.device_controls().map(DeviceControls::key_context)
    }

    pub(super) fn device_controls(&self) -> Option<DeviceControls> {
        if !self.simulator || !self.visible {
            return None;
        }
        self.sim
            .controls(self.device()?, &self.view, self.menu.is_some())
    }
}

const MAC: bool = cfg!(target_os = "macos");

struct Bindings;
impl Global for Bindings {}

pub(crate) fn install_shortcuts(cx: &mut App) {
    if !cx.has_global::<Bindings>() {
        cx.set_global(Bindings);
        cx.bind_keys(bindings(MAC));
    }
}

fn bindings(mac: bool) -> impl Iterator<Item = KeyBinding> {
    SimulatorCommand::ALL
        .into_iter()
        .map(move |command| KeyBinding::new(command.keys(mac), command, Some(command.context())))
}

impl SimulatorCommand {
    const ALL: [Self; 5] = [
        Self::Home,
        Self::ToggleSoftwareKeyboard,
        Self::SaveScreenshot,
        Self::RotateLeft,
        Self::RotateRight,
    ];

    fn keys(self, mac: bool) -> &'static str {
        let (apple, other) = match self {
            Self::Home => ("cmd-shift-h", "ctrl-shift-h"),
            Self::ToggleSoftwareKeyboard => ("cmd-k", "ctrl-k"),
            Self::SaveScreenshot => ("cmd-s", "ctrl-s"),
            Self::RotateLeft => ("cmd-left", "ctrl-left"),
            Self::RotateRight => ("cmd-right", "ctrl-right"),
        };
        if mac { apple } else { other }
    }

    fn context(self) -> &'static str {
        match self {
            Self::Home => "SimulatorHome",
            Self::ToggleSoftwareKeyboard => "SimulatorSoftwareKeyboard",
            Self::SaveScreenshot => "SimulatorScreenshot",
            Self::RotateLeft | Self::RotateRight => "SimulatorRotation",
        }
    }

    fn shortcut(self, mac: bool) -> KeybindingKeystroke {
        KeybindingKeystroke::from_keystroke(Keystroke::parse(self.keys(mac)).unwrap())
    }

    pub(crate) fn is_shortcut(stroke: &Keystroke, mac: bool) -> bool {
        Self::ALL
            .into_iter()
            .any(|command| stroke.should_match(&command.shortcut(mac)))
    }
}

#[derive(Clone, Copy)]
pub(super) struct DeviceControls {
    pub(super) tv: bool,
    keyboard: bool,
    pub(super) live: bool,
    rotates: bool,
    can_save: bool,
}

impl Simulator {
    fn controls(
        &self,
        device: &Device,
        view: &Snapshot,
        menu_open: bool,
    ) -> Option<DeviceControls> {
        if !device.running() || self.activity(&device.udid).is_some() {
            return None;
        }
        let kind = &device.device_type;
        let state = &view.device;
        let capability = (!state.orientation.is_empty()).then_some(state.can_rotate);
        let available = !menu_open && !self.modal();
        Some(DeviceControls {
            tv: kind.product_family == "Apple TV",
            keyboard: kind.software_keyboard(),
            live: available
                && view.live()
                && view.commands.as_ref().is_some_and(|tx| !tx.is_closed()),
            rotates: kind.rotates(capability),
            can_save: available && !self.capturing,
        })
    }
}

impl DeviceControls {
    fn key_context(self) -> KeyContext {
        let mut context = KeyContext::default();
        context.add("SimulatorPane");
        for command in SimulatorCommand::ALL {
            if self.request(command).is_some() {
                context.add(command.context());
            }
        }
        context
    }

    fn supports(self, command: SimulatorCommand) -> bool {
        use SimulatorCommand::*;
        match command {
            Home | SaveScreenshot => true,
            ToggleSoftwareKeyboard => self.keyboard,
            RotateLeft | RotateRight => self.rotates,
        }
    }

    fn request(self, command: SimulatorCommand) -> Option<DeviceRequest> {
        use SimulatorCommand::*;
        if !self.supports(command) {
            return None;
        }
        match command {
            SaveScreenshot => self.can_save.then_some(DeviceRequest::Screenshot),
            _ if !self.live => None,
            Home => Some(DeviceRequest::Press("home")),
            ToggleSoftwareKeyboard => Some(DeviceRequest::Press("hid:12:184")),
            RotateLeft | RotateRight => Some(DeviceRequest::Rotate {
                clockwise: command == RotateRight,
            }),
        }
    }

    fn items(self) -> impl Iterator<Item = SimulatorCommandItem> {
        SimulatorCommand::ALL
            .into_iter()
            .filter_map(move |command| self.item(command))
    }

    pub(super) fn item(self, command: SimulatorCommand) -> Option<SimulatorCommandItem> {
        use SimulatorCommand::*;
        if !self.supports(command) {
            return None;
        }
        let (title, icon) = match command {
            Home if self.tv => ("TV", IconName::Tv),
            Home => ("Home", IconName::Grid3x3),
            ToggleSoftwareKeyboard => ("Toggle Software Keyboard", IconName::Keyboard),
            SaveScreenshot => ("Save Screenshot", IconName::Camera),
            RotateLeft => ("Rotate Left", IconName::RotateCcw),
            RotateRight => ("Rotate Right", IconName::RotateCw),
        };
        Some(SimulatorCommandItem {
            command,
            title,
            icon,
            shortcut: command.shortcut(MAC),
            enabled: self.request(command).is_some(),
            separator_before: command == RotateLeft,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{SimulatorCommand::*, *};
    use crate::{
        session::Phase,
        simulator::{Change, Sheet},
    };
    use gpui::Keymap;
    use serde_json::json;
    use tokio::sync::mpsc;

    fn device(family: &str) -> Device {
        serde_json::from_value(json!({
            "udid":"A","name":"Test","state":"Booted",
            "runtime":{"identifier":"os","name":"OS"},
            "deviceType":{"identifier":"kind","name":"Device","productFamily":family}
        }))
        .unwrap()
    }

    fn live() -> (Snapshot, mpsc::Receiver<Command>) {
        let (tx, rx) = mpsc::channel(8);
        (
            Snapshot {
                phase: Phase::Live,
                commands: Some(tx),
                ..Default::default()
            },
            rx,
        )
    }

    #[test]
    fn the_menu_follows_the_selected_family_and_live_rotation_capability() {
        let sim = Simulator::default();
        let (mut view, _rx) = live();
        let menu = |family, view: &Snapshot| {
            sim.controls(&device(family), view, false)
                .unwrap()
                .items()
                .map(|i| (i.command, i.title, i.separator_before))
                .collect::<Vec<_>>()
        };
        let home = (Home, "Home", false);
        let capture = (SaveScreenshot, "Save Screenshot", false);
        let left = (RotateLeft, "Rotate Left", true);
        let right = (RotateRight, "Rotate Right", false);
        let keyboard = (ToggleSoftwareKeyboard, "Toggle Software Keyboard", false);
        assert_eq!(
            menu("iPhone", &view),
            [home, keyboard, capture, left, right]
        );
        assert_eq!(menu("Apple Vision", &view), [home, capture]);
        view.device.orientation = "portrait".into();
        view.device.can_rotate = true;
        assert_eq!(menu("Apple Vision", &view), [home, capture, left, right]);
        assert_eq!(menu("Apple TV", &view), [(Home, "TV", false), capture]);
        view.device.can_rotate = false;
        assert_eq!(menu("iPad", &view), [home, keyboard, capture]);
        assert_eq!(menu("Apple Watch", &view), [home, capture]);
    }

    #[test]
    fn device_requests_recheck_capabilities_before_mapping_shortcuts_to_the_host() {
        use DeviceRequest::*;
        let sim = Simulator::default();
        let (view, _rx) = live();
        let phone = sim.controls(&device("iPhone"), &view, false).unwrap();
        let tv = sim.controls(&device("Apple TV"), &view, false).unwrap();
        for controls in [phone, tv] {
            assert_eq!(controls.request(Home), Some(Press("home")));
            assert_eq!(controls.request(SaveScreenshot), Some(Screenshot));
        }
        assert_eq!(
            phone.request(ToggleSoftwareKeyboard),
            Some(Press("hid:12:184"))
        );
        assert_eq!(tv.request(ToggleSoftwareKeyboard), None);
        for (command, clockwise) in [(RotateLeft, false), (RotateRight, true)] {
            assert_eq!(phone.request(command), Some(Rotate { clockwise }));
            assert_eq!(tv.request(command), None);
        }
    }

    #[test]
    fn stream_controls_and_screenshot_have_independent_lifetimes() {
        let mut sim = Simulator::default();
        let mut phone = device("iPhone");
        let (mut view, rx) = live();
        let enabled = |s: &Simulator, v: &Snapshot, menu| {
            s.controls(&phone, v, menu)
                .unwrap()
                .items()
                .filter(|i| i.enabled)
                .map(|i| i.command)
                .collect::<Vec<_>>()
        };
        assert!(enabled(&sim, &view, true).is_empty());
        sim.sheet = Some(Sheet::Manager);
        assert!(enabled(&sim, &view, false).is_empty());
        sim.sheet = None;
        sim.capturing = true;
        assert_eq!(
            enabled(&sim, &view, false),
            [Home, ToggleSoftwareKeyboard, RotateLeft, RotateRight]
        );
        sim.capturing = false;
        view.phase = Phase::Reconnecting;
        assert_eq!(enabled(&sim, &view, false), [SaveScreenshot]);
        view.phase = Phase::Live;
        drop(rx);
        assert_eq!(enabled(&sim, &view, false), [SaveScreenshot]);
        sim.pending.insert("other".into(), Change::Shutdown);
        sim.pending.insert("A".into(), Change::Rename("New".into()));
        assert_eq!(enabled(&sim, &view, false), [SaveScreenshot]);
        sim.pending.insert("A".into(), Change::Restart);
        assert!(sim.controls(&phone, &view, false).is_none());
        sim.pending.clear();
        phone.state = "Shutdown".into();
        assert!(sim.controls(&phone, &view, false).is_none());
    }

    #[test]
    fn focused_bindings_yield_to_the_palette_when_the_software_keyboard_is_unavailable() {
        use gpui_component::input::Cut;
        let sim = Simulator::default();
        let (view, _rx) = live();
        let phone = sim.controls(&device("iPhone"), &view, false).unwrap();
        let tv = sim.controls(&device("Apple TV"), &view, false).unwrap();
        let connecting = sim
            .controls(&device("iPad"), &Snapshot::default(), false)
            .unwrap();
        for (mac, toggle, save, home, left, right) in [
            (
                true,
                "cmd-k",
                "cmd-s",
                "cmd-shift-h",
                "cmd-left",
                "cmd-right",
            ),
            (
                false,
                "ctrl-k",
                "ctrl-s",
                "ctrl-shift-h",
                "ctrl-left",
                "ctrl-right",
            ),
        ] {
            let mut map = Keymap::new(vec![KeyBinding::new(toggle, Cut, Some("Desktop"))]);
            map.add_bindings(bindings(mac));
            let resolve = |key, controls: Option<DeviceControls>| {
                let mut path = vec![KeyContext::parse("Desktop").unwrap()];
                if let Some(controls) = controls {
                    path.push(controls.key_context());
                }
                map.bindings_for_input(&[Keystroke::parse(key).unwrap()], &path)
                    .0
            };
            for (key, command) in [
                (toggle, ToggleSoftwareKeyboard),
                (save, SaveScreenshot),
                (home, Home),
                (left, RotateLeft),
                (right, RotateRight),
            ] {
                let stroke = Keystroke::parse(key).unwrap();
                assert!(SimulatorCommand::is_shortcut(&stroke, mac));
                assert!(!SimulatorCommand::is_shortcut(&stroke, !mac));
                assert!(resolve(key, Some(phone))[0].action().partial_eq(&command));
                if mac == MAC {
                    assert!(stroke.should_match(&phone.item(command).unwrap().shortcut));
                }
            }
            for controls in [None, Some(tv), Some(connecting)] {
                assert!(resolve(toggle, controls)[0].action().partial_eq(&Cut));
                assert!(resolve(left, controls).is_empty());
            }
            assert!(
                resolve(save, Some(connecting))[0]
                    .action()
                    .partial_eq(&SaveScreenshot)
            );
            assert!(resolve(home, Some(tv))[0].action().partial_eq(&Home));
        }
    }
}
