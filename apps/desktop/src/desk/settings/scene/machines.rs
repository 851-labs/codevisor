use super::{Event, Request, Scene};
use desktop_machines::{MachineEvent, MachineRequest, MachinesPane};
use desktop_settings::{SettingsEvent, SettingsTab};
use gpui::{Context, Entity, Focusable, WeakEntity, Window, prelude::*};

impl Request {
    pub(super) fn target_tab(&self) -> Option<SettingsTab> {
        match self {
            Self::Archive(_) => Some(SettingsTab::Sandboxes),
            Self::DesktopSetup => Some(SettingsTab::Machines),
            _ => None,
        }
    }
}

impl Scene {
    pub(super) fn open_target(
        target: &mut Option<Request>,
        view: &Entity<MachinesPane>,
        tab: SettingsTab,
        cx: &mut Context<Self>,
    ) {
        let Some(request) = target
            .take()
            .filter(|request| request.target_tab() == Some(tab))
        else {
            return;
        };
        view.update(cx, |v, cx| match request {
            Request::DesktopSetup => v.show_connected_machine(cx),
            Request::Archive(archive) => v.show_archive(archive, cx),
            _ => {}
        });
    }
    pub(super) fn machine_page(&self, cx: &gpui::App) -> Option<Entity<MachinesPane>> {
        let desk = self.owner()?.upgrade()?;
        desk.read(cx).machines_view.as_ref()?.upgrade()
    }

    pub(super) fn dismiss_machine(&mut self, cx: &mut Context<Self>) {
        if let Some(view) = self.machine_page(cx) {
            view.update(cx, |pane, cx| pane.back(cx));
        }
    }

    pub(super) fn machines(&mut self, sandboxes: bool, w: &mut Window, cx: &mut Context<Self>) {
        let Some(owner) = self.owner().and_then(WeakEntity::upgrade) else {
            return;
        };
        let Some(settings) = self.view().cloned() else {
            return;
        };
        let tab = if sandboxes {
            SettingsTab::Sandboxes
        } else {
            SettingsTab::Machines
        };
        if settings.read(cx).current_tab() != tab {
            return;
        }
        let client = owner.read(cx).connected_client();
        let (back, forward) = settings.read(cx).history_buttons();
        let view =
            cx.new(|cx| MachinesPane::new(client, sandboxes, w, cx).with_history(back, forward));
        owner.update(cx, |desk, cx| {
            desk.machines_view = Some(view.downgrade());
            desk.configure_machines(&view, cx);
            if let Some(cloud) = &desk.cloud {
                view.update(cx, |v, cx| v.set_cloud_session(Some(cloud.clone()), cx));
            }
        });
        Self::open_target(&mut self.machine_target, &view, tab, cx);
        cx.subscribe(&view, |scene, source, event: &MachineEvent, cx| {
            if scene.machine_page(cx).as_ref() != Some(&source) {
                return;
            }
            match event {
                MachineEvent::Back | MachineEvent::Forward | MachineEvent::Close => {
                    if let Some(settings) = scene.view() {
                        settings.update(cx, |pane, cx| match event {
                            MachineEvent::Back => pane.back(cx),
                            MachineEvent::Forward => pane.forward(cx),
                            _ => pane.dismiss(cx),
                        });
                    }
                }
                MachineEvent::DirectPathsChanged(enabled) => {
                    cx.emit(Event::Settings(SettingsEvent::DirectPathsChanged(*enabled)));
                }
                MachineEvent::Changed => {
                    if let Some(desk) = scene.owner().and_then(WeakEntity::upgrade) {
                        desk.read(cx).refresh();
                    }
                    cx.emit(Event::Machine(MachineEvent::Changed));
                }
                event => cx.emit(Event::Machine(event.clone())),
            }
        })
        .detach();
        cx.subscribe(&view, |scene, source, event: &MachineRequest, cx| {
            if scene.machine_page(cx).as_ref() == Some(&source) {
                cx.emit(Event::Access(event.clone()));
            }
        })
        .detach();
        cx.observe(&view, |scene, source, cx| {
            if scene.machine_page(cx).as_ref() == Some(&source)
                && let Some(view) = scene.view()
            {
                let busy = source.read(cx).editing();
                view.update(cx, |pane, cx| pane.set_machine_busy(busy, cx));
            }
        })
        .detach();
        settings.update(cx, |pane, cx| {
            pane.mount_machine_page(tab, view.clone().into(), cx)
        });
        view.read(cx).focus_handle(cx).focus(w, cx);
        cx.notify();
    }
}
