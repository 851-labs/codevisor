mod status;
#[cfg(test)]
mod tests;
mod view;

use super::{Inspector, Tab};
use desktop_core::{Client, ConnectionId, navigation::Machine};
use desktop_ui::run;
use gpui::{AnyView, App, Context, Task};
use status::{Phase, check};
use std::time::Duration;

pub(super) const TITLE: &str = "Desktop";
const SETUP: &str = "desktop-setup-v1";
const SHARING: &str = "screen-sharing-v1";
const CHECK_TIMEOUT: Duration = Duration::from_secs(12);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DesktopAction {
    Open,
    Setup,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DesktopEvent {
    pub connection: ConnectionId,
    pub machine_id: String,
    pub instance_id: String,
    pub action: DesktopAction,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct Target {
    connection: ConnectionId,
    machine_id: String,
    instance_id: String,
    name: String,
    platform: String,
    shared: bool,
    setup: bool,
}

type Preview = dyn Fn(&Client, &Machine, &mut App) -> Option<AnyView>;

#[derive(Default)]
pub(super) struct Desktop {
    target: Option<Target>,
    machine: Option<Machine>,
    phase: Phase,
    request: Option<Task<()>>,
    preview: Option<AnyView>,
    make_preview: Option<Box<Preview>>,
}

impl Inspector {
    pub fn on_desktop_preview(
        mut self,
        make: impl Fn(&Client, &Machine, &mut App) -> Option<AnyView> + 'static,
    ) -> Self {
        self.desktop.make_preview = Some(Box::new(make));
        self
    }

    pub fn set_desktop_machine(&mut self, machine: Option<&Machine>, cx: &mut Context<Self>) {
        let target = machine.and_then(|m| Target::new(&self.clients.workspace, m));
        if self.desktop.target == target {
            return;
        }
        self.desktop.hide();
        self.desktop.target = target;
        self.desktop.machine = machine.cloned();
        self.load_desktop(cx);
        cx.notify();
    }

    pub fn desktop_changed(&mut self, machine: &Machine, cx: &mut Context<Self>) {
        if self.desktop.target != Target::new(&self.clients.workspace, machine) {
            self.set_desktop_machine(Some(machine), cx);
        } else {
            self.desktop.request = None;
            self.load_desktop(cx);
        }
    }

    fn desktop_target(&self) -> Option<&Target> {
        let target = self.desktop.target.as_ref()?;
        (self.tab == Tab::Machine
            && !self.collapsed.contains(TITLE)
            && target.connection == self.clients.workspace.connection_id())
        .then_some(target)
    }

    pub(super) fn load_desktop(&mut self, cx: &mut Context<Self>) {
        let Some(target) = self.desktop_target().cloned() else {
            return;
        };
        if self.desktop.request.is_some() {
            return;
        }
        let client = self.clients.workspace.clone();
        let expected = target.clone();
        self.desktop.request = Some(run(
            cx,
            async move { tokio::time::timeout(CHECK_TIMEOUT, check(&client, &expected)).await? },
            move |this, result, cx| {
                if this.desktop_target() != Some(&target) {
                    return;
                }
                this.desktop.request = None;
                let next = this
                    .desktop
                    .phase
                    .transition(result.unwrap_or(Phase::Failed));
                let changed = this.desktop.phase.permits(DesktopAction::Open)
                    != next.permits(DesktopAction::Open);
                this.desktop.phase = next;
                if changed {
                    this.refresh_desktop_preview(cx);
                }
            },
        ));
    }

    pub fn refresh_desktop_preview(&mut self, cx: &mut Context<Self>) {
        let desktop = &self.desktop;
        let client = &self.clients.workspace;
        let preview = self.desktop_target().and_then(|target| {
            let machine = desktop.machine.as_ref()?;
            if !desktop.phase.permits(DesktopAction::Open) || !target.matches(client, machine) {
                return None;
            }
            desktop.make_preview.as_ref()?(client, machine, cx)
        });
        if preview.is_some() || desktop.preview.is_some() {
            self.desktop.preview = preview;
            cx.notify();
        }
    }

    fn desktop_event(&self, action: DesktopAction) -> Option<DesktopEvent> {
        let target = self.desktop_target()?;
        self.desktop
            .phase
            .permits(action)
            .then(|| target.event(action))
    }
}

impl Desktop {
    pub(super) fn hide(&mut self) {
        self.request = None;
        self.preview = None;
        self.phase = Phase::Checking;
    }
}

impl Target {
    fn new(client: &Client, machine: &Machine) -> Option<Self> {
        let instance = machine.machine_id.as_ref()?;
        let shared = machine.supports(SHARING);
        let setup = machine.platform == "linux" && machine.supports(SETUP);
        if !client.is_remote()
            || machine.id.trim().is_empty()
            || instance.trim().is_empty()
            || (!shared && !setup)
        {
            return None;
        }
        Some(Self {
            connection: client.connection_id(),
            machine_id: machine.id.clone(),
            instance_id: instance.clone(),
            name: machine.name.clone(),
            platform: machine.platform.clone(),
            shared,
            setup,
        })
    }

    fn matches(&self, client: &Client, machine: &Machine) -> bool {
        self.connection == client.connection_id()
            && self.machine_id == machine.id
            && Some(&self.instance_id) == machine.machine_id.as_ref()
            && self.platform == machine.platform
    }

    fn event(&self, action: DesktopAction) -> DesktopEvent {
        DesktopEvent {
            connection: self.connection,
            machine_id: self.machine_id.clone(),
            instance_id: self.instance_id.clone(),
            action,
        }
    }
}
