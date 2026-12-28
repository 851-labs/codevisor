use super::{Overlay, Scene};
use desktop_projects::{ManageProjects, ProjectEvent, ProjectPicker};
use desktop_settings::SettingsTab;
use gpui::{Context, Entity, Focusable, WeakEntity, Window, prelude::*};

impl Scene {
    pub(crate) fn set_local_projects(&mut self, owner: super::Owner, cx: &mut Context<Self>) {
        if self.local_projects == owner {
            return;
        }
        self.local_projects = owner;
        if self.owner().is_none() {
            if self
                .overlay
                .as_ref()
                .is_some_and(Overlay::is::<ProjectPicker>)
            {
                self.overlay = None;
            }
            if let Some(view) = self.view() {
                self.configure_local_projects(view, cx);
            }
            cx.notify();
        }
    }

    fn project_owner(&self, cx: &gpui::App) -> Option<Entity<super::Desk>> {
        if let Some(owner) = self.owner() {
            return owner.upgrade();
        }
        let owner = self.local_projects.as_ref()?.upgrade()?;
        let desk = owner.read(cx);
        desk.verified_navigation()?;
        desk.connected_client()
            .is_local_installation(desk.machine())
            .then_some(owner)
    }

    pub(super) fn configure_local_projects(
        &self,
        view: &Entity<desktop_settings::SettingsPane>,
        cx: &mut Context<Self>,
    ) {
        let source = self
            .local_projects
            .as_ref()
            .and_then(WeakEntity::upgrade)
            .map(|owner| {
                let desk = owner.read(cx);
                (desk.connected_client(), desk.machine().clone())
            });
        view.update(cx, |pane, cx| {
            pane.set_local_projects(
                source
                    .as_ref()
                    .map(|(client, machine)| (client.clone(), machine)),
                cx,
            )
        });
    }

    pub(super) fn add_project(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(owner) = self.project_owner(cx) else {
            return;
        };
        let picker =
            cx.new(|cx| super::Desk::project_picker(&owner, self.owner().is_some(), w, cx));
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
                    if let Some(owner) = scene.project_owner(cx) {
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
        self.overlay = Some(Overlay::project_picker(picker, cx));
        cx.notify();
    }

    fn open_project(
        &mut self,
        picker: &Entity<ProjectPicker>,
        project: Option<&str>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(owner) = self.project_owner(cx) else {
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
