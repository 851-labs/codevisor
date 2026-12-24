use super::{Overlay, Scene};
use desktop_projects::{ManageProjects, ProjectEvent, ProjectPicker};
use desktop_settings::SettingsTab;
use gpui::{Context, Entity, Focusable, WeakEntity, Window, prelude::*};

impl Scene {
    pub(super) fn add_project(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(owner) = self.owner().and_then(WeakEntity::upgrade) else {
            return;
        };
        let picker = cx.new(|cx| {
            cx.observe_in(&owner, w, |picker: &mut ProjectPicker, desk, w, cx| {
                picker.set_routes(desk.read(cx).project_routes(), w, cx);
            })
            .detach();
            let desk = owner.read(cx);
            let machine = desk.machine_id().to_owned();
            let mut picker = ProjectPicker::add_project(desk.connected_client(), &machine, w, cx);
            picker.set_routes(owner.read(cx).project_routes(), w, cx);
            picker
        });
        cx.subscribe_in(&picker, w, |scene, picker, event: &ProjectEvent, w, cx| {
            if !scene.overlay.as_ref().is_some_and(|o| o.contains(picker)) {
                return;
            }
            match event {
                ProjectEvent::Close => scene.dismiss(w, cx),
                ProjectEvent::Selected(project) => {
                    scene.open_project(
                        picker,
                        project.as_ref().map(|project| project.id.as_str()),
                        w,
                        cx,
                    );
                }
                ProjectEvent::Changed => {
                    if let Some(owner) = scene.owner().and_then(WeakEntity::upgrade) {
                        owner.read(cx).refresh();
                    }
                }
            }
        })
        .detach();
        cx.subscribe_in(
            &picker,
            w,
            |scene, picker, event: &ManageProjects, w, cx| {
                if scene.overlay.as_ref().is_some_and(|o| o.contains(picker)) {
                    scene.open_project(picker, event.project_id.as_deref(), w, cx);
                }
            },
        )
        .detach();
        picker.read(cx).focus_handle(cx).focus(w, cx);
        self.overlay = Some(Overlay::new(picker, 480., 450.));
        cx.notify();
    }

    fn open_project(
        &mut self,
        picker: &Entity<ProjectPicker>,
        project: Option<&str>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(owner) = self.owner().and_then(WeakEntity::upgrade) else {
            return;
        };
        let machine = picker.read(cx).machine_id().to_owned();
        let connection = picker.read(cx).connection_id();
        let added = picker.read(cx).added_project_id().map(str::to_owned);
        self.dismiss(w, cx);
        let desk = owner.read(cx);
        let Some(client) = desk
            .session_client(Some(&machine))
            .filter(|c| Some(c.connection_id()) == connection)
        else {
            return;
        };
        if let Some(peer) = desk.peer(client.connection_id()) {
            peer.read(cx).refresh();
        } else {
            desk.refresh();
        }
        if let Some(view) = self.view() {
            view.update(cx, |pane, cx| match project {
                Some(id) => pane.show_checkout(&machine, id, cx),
                None => pane.show(SettingsTab::Projects, cx),
            });
        }
        if let Some(id) = added {
            desktop_projects::offer_session_import(client, id, w, cx);
        }
    }
}
