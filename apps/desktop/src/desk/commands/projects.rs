use super::{Desk, Overlay};
use crate::desk::fleet::{PeerAction, PeerTarget};
use desktop_projects::{ManageProjects, MissingCheckout, ProjectEvent, ProjectPicker};
use gpui::{Context, Entity, Focusable, Window, prelude::*};

impl Desk {
    pub(crate) fn project_picker(
        owner: &Entity<Self>,
        include_peers: bool,
        w: &mut Window,
        cx: &mut Context<ProjectPicker>,
    ) -> ProjectPicker {
        let desk = owner.read(cx);
        let machine = desk.machine_id().to_owned();
        let mut picker = ProjectPicker::add_project(desk.connected_client(), &machine, w, cx);
        if include_peers {
            cx.observe_in(owner, w, |picker, desk, w, cx| {
                picker.set_routes(desk.read(cx).project_routes(), w, cx);
            })
            .detach();
            picker.set_routes(owner.read(cx).project_routes(), w, cx);
        }
        picker
    }

    fn project_client(&self, machine: &str) -> Option<desktop_core::Client> {
        self.session_client(Some(machine))
            .filter(|client| !client.is_runner())
    }

    pub(in crate::desk) fn new_project(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.add_project_on(&self.machine.id.clone(), window, cx)
    }

    pub(in crate::desk) fn add_project_on(
        &mut self,
        machine: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(client) = self.project_client(machine) else {
            return;
        };
        let picker = cx.new(|cx| ProjectPicker::add_project(client, machine, window, cx));
        self.show_project_picker(picker, None, window, cx);
    }

    pub(in crate::desk) fn setup_checkout(
        &mut self,
        missing: MissingCheckout,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(client) = self.project_client(&missing.machine_id) else {
            return;
        };
        let picker = cx.new(|cx| ProjectPicker::checkout(client, missing.clone(), w, cx));
        let owner = self.active_launcher().clone();
        self.show_project_picker(picker, Some((owner, missing)), w, cx);
    }

    fn show_project_picker(
        &mut self,
        picker: Entity<ProjectPicker>,
        checkout: Option<(Entity<crate::launch::Launcher>, MissingCheckout)>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        picker.update(cx, |picker, cx| {
            picker.set_routes(self.project_routes(), window, cx)
        });
        cx.subscribe_in(
            &picker,
            window,
            move |desk, picker, event: &ProjectEvent, w, cx| {
                if !desk.overlay.as_ref().is_some_and(|o| o.contains(picker)) {
                    return;
                }
                if matches!(event, ProjectEvent::Close) {
                    desk.dismiss_overlay(w, cx);
                    return;
                }
                let target = picker.read(cx).machine_id().to_owned();
                let Some(client) = desk.project_client(&target).filter(|client| {
                    picker.read(cx).connection_id() == Some(client.connection_id())
                }) else {
                    desk.notice = Some(
                        "The project’s machine disconnected. Reopen the picker to continue.".into(),
                    );
                    desk.dismiss_overlay(w, cx);
                    return;
                };
                let connection = client.connection_id();
                if let Some(owner) = desk.peer(connection) {
                    owner.read(cx).refresh();
                } else {
                    desk.refresh();
                }
                if let ProjectEvent::Selected(project) = event {
                    if let Some((owner, missing)) = &checkout {
                        desk.dismiss(w, cx);
                        if target == missing.machine_id
                            && desk.state.selected.is_none()
                            && desk.visible
                            && desk.bots.is_none()
                            && desk.active_launcher() == owner
                            && owner.read(cx).connection() == Some(connection)
                            && let Some(project) = project
                        {
                            let directory = picker.read(cx).directory(project);
                            owner.update(cx, |home, cx| {
                                home.finish_checkout(missing, project.clone(), directory, w, cx)
                            });
                        }
                        return;
                    }
                    desk.dismiss(w, cx);
                    desk.accept_project(picker, project.as_ref(), w, cx);
                }
            },
        )
        .detach();
        cx.subscribe_in(
            &picker,
            window,
            |desk, picker, event: &ManageProjects, w, cx| {
                if desk.overlay.as_ref().is_some_and(|o| o.contains(picker)) {
                    let machine = picker.read(cx).machine_id().to_owned();
                    desk.manage_projects_on(&machine, event.project_id.clone(), w, cx);
                }
            },
        )
        .detach();
        picker.read(cx).focus_handle(cx).focus(window, cx);
        self.project_picker = Some(picker.downgrade());
        self.overlay = Some(Overlay::new(picker, 480., 450.));
        cx.notify();
    }

    pub(crate) fn accept_project(
        &mut self,
        picker: &Entity<ProjectPicker>,
        project: Option<&desktop_projects::Selection>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let target = picker.read(cx).machine_id().to_owned();
        let Some(client) = self
            .project_client(&target)
            .filter(|client| picker.read(cx).connection_id() == Some(client.connection_id()))
        else {
            return;
        };
        if let Some(project) = project
            && (!self.visible || self.bots.is_none())
        {
            let confirmed = picker
                .read(cx)
                .directory(project)
                .map(|d| (client.connection_id(), d));
            self.get_started(w, cx);
            self.home.update(cx, |launcher, cx| {
                launcher.choose_project(&target, project.clone(), confirmed, cx)
            });
        }
        if let Some(id) = picker.read(cx).added_project_id().map(str::to_owned) {
            desktop_projects::offer_session_import(client, id, w, cx);
        }
    }

    fn manage_projects_on(
        &mut self,
        machine: &str,
        project: Option<String>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if machine == self.machine.id {
            self.manage_projects(project.as_deref(), w, cx);
        } else if let Some(client) = self.project_client(machine) {
            self.dismiss(w, cx);
            self.send_to_peer(
                PeerTarget {
                    connection: client.connection_id(),
                    action: PeerAction::Projects(project),
                },
                cx,
            );
        }
    }

    pub(in crate::desk) fn manage_projects(
        &mut self,
        project: Option<&str>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        use crate::desk::settings::Request;
        if self.client.is_runner() {
            return;
        }
        self.show_settings(
            project.map_or(
                Request::Tab(desktop_settings::SettingsTab::Projects),
                |id| Request::Project(id.to_owned()),
            ),
            w,
            cx,
        );
    }
}
