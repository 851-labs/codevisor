use super::{Catalog, Control, LaunchEvent, Launcher, Menu, Target};
use desktop_projects::{
    AddProjectTarget, ManageProjects, MissingCheckout, ProjectDirectory, ProjectEvent,
    ProjectPicker, Selection,
};
use desktop_ui::run;
use gpui::{Context, Entity, Focusable, Window, prelude::*};

impl Launcher {
    pub fn set_pane_cwd(&mut self, cwd: String, cx: &mut Context<Self>) {
        if self.draft.target.pane().is_none()
            || self.pane_cwd.as_ref() == Some(&cwd)
            || self.sending.is_some()
        {
            return;
        }
        self.pane_cwd = Some(cwd);
        self.loading = None;
        self.selection = Default::default();
        self.catalog = Catalog::default();
        self.close_picker(cx);
        self.reset_skills(cx);
        self.reload(cx);
    }

    pub(super) fn cwd(&self) -> Option<&str> {
        self.draft.target.cwd().or(self.pane_cwd.as_deref())
    }

    pub fn reload(&mut self, cx: &mut Context<Self>) {
        if self.sending.is_some() || !self.routed() {
            return;
        }
        if self.client.is_runner() && !self.runner_ready() {
            self.load_runner_project(cx);
        } else if let Target::Pending(project) = &self.draft.target
            && !self.draft.identity.created()
        {
            self.resolve_directory(project.clone(), cx);
        } else {
            self.load_models(cx);
        }
    }

    fn resolve_directory(&mut self, selection: Selection, cx: &mut Context<Self>) {
        if !self.routed() {
            return;
        }
        let client = self.client.clone();
        let connection = client.connection_id();
        let machine = self.draft.machine.clone();
        let project = selection.clone();
        self.resolving = Some(run(
            cx,
            async move { ProjectDirectory::load(&client, &machine, &project).await },
            move |this, result, cx| {
                this.resolving = None;
                if !this.routed()
                    || this.client.connection_id() != connection
                    || this.draft.target.selection() != Some(&selection)
                    || this.sending.is_some()
                {
                    return;
                }
                let editing = this.attachments.staging() || this.editor.read(cx).text().len() != 0;
                match result.map(|folder| this.draft.directory_target(selection, folder, editing)) {
                    Ok(next) if next.pending() => {
                        this.draft
                            .retarget(next, &desktop_chat::composer::prompt(this.editor.read(cx)));
                        this.loading = None;
                        this.catalog = Catalog::default();
                        this.selection = Default::default();
                        this.reset_skills(cx);
                        this.error = Some("The project is no longer on this machine. Choose another project or No Project.".into());
                    }
                    Ok(next) => this.apply_target(next, cx),
                    Err(error) if this.draft.target.pending() => {
                        this.error = Some(format!("{error:#}"))
                    }
                    Err(_) => {}
                }
            },
        ));
        if self.draft.target.pending() {
            cx.notify();
        }
    }

    pub(crate) fn finish_checkout(
        &mut self,
        expected: &MissingCheckout,
        selection: Selection,
        directory: Option<ProjectDirectory>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.routed()
            || self.draft.target.missing() != Some(expected)
            || self.configuration_locked()
        {
            return;
        }
        let target = Target::resolved(selection, directory);
        if target.pending() || !self.can_submit(cx) {
            self.apply_target(target, cx);
            return;
        }
        self.draft.target = target;
        self.save_draft(cx);
        self.reset_skills(cx);
        self.submit(w, cx);
    }

    pub(crate) fn select_project(&mut self, project: Option<Selection>, cx: &mut Context<Self>) {
        if self.configuration_locked() || !self.routed() || self.draft.target.pane().is_some() {
            return;
        }
        if self.client.is_runner() && project.is_none() {
            return;
        }
        let mut project = project;
        if self.client.is_runner()
            && let Some(project) = &mut project
        {
            project.new_worktree = false;
        }
        self.menu = None;
        self.apply_target(self.draft.target.activated(project), cx);
        cx.notify();
    }

    fn apply_target(&mut self, next: Target, cx: &mut Context<Self>) {
        if self.draft.target == next && (!next.pending() || self.resolving.is_some()) {
            return;
        }
        if !self.draft.target.same_destination(&next) {
            self.worktree = None;
            self.send_error = None;
        }
        self.resolving = None;
        let refresh =
            self.draft.target.pending() || next.pending() || self.draft.target.cwd() != next.cwd();
        if next.location().is_none()
            && matches!(self.menu, Some(Menu::Picker(Control::Location, _)))
        {
            self.menu = None;
        }
        let project_changed = self.draft.target.selection().map(|s| &s.id)
            != next.selection().map(|s| &s.id)
            || self.draft.target.missing() != next.missing();
        if project_changed {
            self.cancel_prewarm(cx);
        }
        self.draft
            .retarget(next, &desktop_chat::composer::prompt(self.editor.read(cx)));
        if refresh {
            self.error = None;
            self.loading = None;
            self.selection = Default::default();
            if matches!(self.menu, Some(Menu::Model(_))) {
                self.menu = None;
            }
            self.catalog = Catalog::default();
            self.reload(cx);
        }
        if project_changed || refresh {
            self.reset_skills(cx);
        }
        self.prewarm_sandbox(cx);
    }

    pub(super) fn open_picker(
        &mut self,
        control: Control,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.configuration_locked() || !self.routed() || self.client.is_runner() {
            return;
        }
        let missing = self.draft.target.missing();
        let picker = match (self.draft.target.picker(control), control, missing) {
            (Some(target), _, _) => cx.new(|cx| {
                ProjectPicker::open(self.client.clone(), &self.draft.machine, target, window, cx)
            }),
            (_, Control::Location, Some(missing)) => cx.new(|cx| {
                ProjectPicker::pending_location(self.client.clone(), missing.clone(), window, cx)
            }),
            _ => return,
        };
        picker.update(cx, |view, cx| {
            view.set_routes(self.fleet.projects(), window, cx);
            view.set_missing_checkout(missing, cx);
        });
        self.dismiss_commands(cx);
        self.watch_picker(&picker, window, cx);
        self.menu = Some(Menu::Picker(control, picker));
        cx.notify();
    }

    fn watch_picker(
        &self,
        picker: &Entity<ProjectPicker>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        cx.subscribe_in(picker, window, Self::project_event)
            .detach();
        cx.subscribe_in(
            picker,
            window,
            |this, picker, missing: &MissingCheckout, w, cx| {
                if this.is_current(picker)
                    && this.routed()
                    && missing.machine_id == this.draft.machine
                {
                    this.apply_target(Target::Missing(missing.clone()), cx);
                    this.dismiss(w, cx);
                }
            },
        )
        .detach();
        cx.subscribe_in(
            picker,
            window,
            |this, picker, target: &AddProjectTarget, w, cx| {
                if this.is_current(picker)
                    && this.routed()
                    && target.machine_id == this.draft.machine
                {
                    this.dismiss(w, cx);
                    cx.emit(LaunchEvent::AddProject(target.machine_id.clone()));
                }
            },
        )
        .detach();
        cx.subscribe_in(
            picker,
            window,
            |this, picker, event: &ManageProjects, window, cx| {
                if this.is_current(picker) {
                    this.dismiss(window, cx);
                    cx.emit(LaunchEvent::ManageProjects(event.project_id.clone()));
                }
            },
        )
        .detach();
    }

    fn is_current(&self, picker: &Entity<ProjectPicker>) -> bool {
        matches!(&self.menu, Some(Menu::Picker(_, active)) if active == picker)
    }

    fn project_event(
        &mut self,
        picker: &Entity<ProjectPicker>,
        event: &ProjectEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.is_current(picker)
            || !self.routed()
            || picker.read(cx).machine_id() != self.draft.machine
        {
            return;
        }
        let update = self
            .draft
            .target
            .picker_update(event, |selection| picker.read(cx).directory(selection));
        if let Some(next) = update.target {
            self.apply_target(next, cx);
        }
        if update.dismiss {
            self.dismiss(window, cx);
        } else {
            cx.notify();
        }
    }

    pub(super) fn observe_pickers(&self, window: &mut Window, cx: &mut Context<Self>) {
        cx.on_focus_in(&self.focus, window, |this, _, cx| {
            if !this.client.is_runner()
                && this.menu.is_none()
                && this.loading.is_none()
                && this.resolving.is_none()
                && !this.configuration_locked()
                && let Some(project) = this.draft.target.selection()
            {
                this.resolve_directory(project.clone(), cx);
            }
        })
        .detach();
        cx.on_focus_out(&self.focus, window, |this, _, _, cx| {
            this.close_picker(cx);
            this.dismiss_commands(cx);
        })
        .detach();
        cx.on_focus(&self.editor.focus_handle(cx), window, |this, _, cx| {
            this.close_picker(cx)
        })
        .detach();
    }

    pub(super) fn close_picker(&mut self, cx: &mut Context<Self>) {
        if self.menu.is_some() {
            self.menu = None;
            cx.notify();
        }
    }
}
