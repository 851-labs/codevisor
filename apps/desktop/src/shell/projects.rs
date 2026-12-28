use super::{Desk, Overlay, Shell};
use desktop_projects::{ProjectEvent, ProjectPicker};
use gpui::{App, Context, Entity, Focusable, Window, prelude::*};

fn unique<T>(mut candidates: impl Iterator<Item = T>) -> Option<T> {
    let first = candidates.next()?;
    candidates.next().is_none().then_some(first)
}

impl Shell {
    fn local_desk(&self, cx: &App) -> Option<usize> {
        if self.current.is_some() || self.resetting {
            return None;
        }
        unique(self.desks.iter().enumerate().filter_map(|(index, server)| {
            let desk = server.desk.read(cx);
            let client = desk.connected_client();
            (server.device.is_none()
                && desk.verified_navigation().is_some()
                && client.is_local_installation(desk.machine()))
            .then_some(index)
        }))
    }

    pub(super) fn local_project_index(&self, cx: &App) -> Option<usize> {
        let index = self.local_desk(cx)?;
        (self.connecting.is_none()
            && self.machines.interrupted_machine().is_none()
            && self.local_projects.as_ref() == Some(&self.desks[index].desk.downgrade()))
        .then_some(index)
    }

    pub(super) fn sync_local_projects(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let owner = self.local_desk(cx).map(|i| self.desks[i].desk.downgrade());
        if self.local_projects == owner {
            return;
        }
        self.local_projects = owner.clone();
        if self.connection_overlay.take().is_some() && self.current.is_none() {
            self.restore_focus(w, cx);
        }
        if let Some(scene) = self.settings() {
            scene.update(cx, |scene, cx| scene.set_local_projects(owner, cx));
        }
        cx.notify();
    }

    pub(super) fn choosing_project(&self) -> bool {
        self.connection_overlay
            .as_ref()
            .is_some_and(Overlay::is::<ProjectPicker>)
    }

    pub(super) fn close_local_project(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.connection_overlay = None;
        self.restore_focus(w, cx);
    }

    pub(super) fn open_local_project(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if !self.connection_commands_available(w, cx) || self.connection_overlay.is_some() {
            return;
        }
        let Some(index) = self.local_project_index(cx) else {
            return;
        };
        let source = self.desks[index].desk.downgrade();
        let picker = cx.new(|cx| Desk::project_picker(&self.desks[index].desk, false, w, cx));
        cx.subscribe_in(
            &picker,
            w,
            move |this, picker, event: &ProjectEvent, w, cx| {
                if !this
                    .connection_overlay
                    .as_ref()
                    .is_some_and(|view| view.contains(picker))
                {
                    return;
                }
                if matches!(event, ProjectEvent::Close) {
                    this.close_local_project(w, cx);
                    return;
                }
                let Some((index, desk)) = this.local_project_index(cx).and_then(|index| {
                    let desk = &this.desks[index].desk;
                    (desk.downgrade() == source && matches_picker(desk, picker, cx))
                        .then(|| (index, desk.clone()))
                }) else {
                    this.close_local_project(w, cx);
                    return;
                };
                desk.read(cx).refresh();
                if let ProjectEvent::Selected(project) = event {
                    this.connection_overlay = None;
                    desk.update(cx, |desk, cx| {
                        desk.accept_project(picker, project.as_ref(), w, cx)
                    });
                    this.select(Some(index), w, cx);
                }
            },
        )
        .detach();
        picker.read(cx).focus_handle(cx).focus(w, cx);
        self.connection_overlay = Some(Overlay::project_picker(picker, cx));
        cx.notify();
    }
}

fn matches_picker(desk: &Entity<Desk>, picker: &Entity<ProjectPicker>, cx: &App) -> bool {
    let desk = desk.read(cx);
    let picker = picker.read(cx);
    picker.machine_id() == desk.machine_id()
        && picker.connection_id() == Some(desk.connected_client().connection_id())
}

#[cfg(test)]
mod tests {
    use super::unique;

    #[test]
    fn only_one_eligible_local_connection_can_receive_folder_selections() {
        assert_eq!(unique(std::iter::empty::<u64>()), None);
        assert_eq!(unique([45].into_iter()), Some(45));
        assert_eq!(unique([45, 72].into_iter()), None);
        assert_eq!(unique([72, 45].into_iter()), None);
        assert_eq!(unique([45, 45].into_iter()), None);
    }
}
