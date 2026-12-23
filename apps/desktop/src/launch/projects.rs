use super::{Catalog, Control, LaunchEvent, Launcher, Menu, Target};
use desktop_projects::{ManageProjects, ProjectDirectory, ProjectEvent, ProjectPicker, Selection};
use desktop_ui::run;
use gpui::{Context, Entity, Focusable, Window, prelude::*};

impl Launcher {
    pub fn reload(&mut self, cx: &mut Context<Self>) {
        if let Target::Pending(project) = &self.draft.target {
            self.resolve_directory(project.clone(), cx);
        } else {
            self.load_models(cx);
        }
    }

    fn resolve_directory(&mut self, selection: Selection, cx: &mut Context<Self>) {
        let client = self.client.clone();
        let machine = self.draft.machine.clone();
        self.resolving = Some(run(
            cx,
            async move {
                let directory = ProjectDirectory::load(&client, &machine, &selection).await?;
                Ok(Target::resolved(selection, directory))
            },
            |this, result, cx| {
                this.resolving = None;
                match result {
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

    pub(crate) fn select_project(&mut self, project: Option<Selection>, cx: &mut Context<Self>) {
        if self.sending.is_some() || self.draft.target.pane().is_some() {
            return;
        }
        self.menu = None;
        self.apply_target(self.draft.target.activated(project), cx);
        cx.notify();
    }

    fn apply_target(&mut self, next: Target, cx: &mut Context<Self>) {
        if self.draft.target == next && (!next.pending() || self.resolving.is_some()) {
            return;
        }
        self.resolving = None;
        let refresh =
            self.draft.target.pending() || next.pending() || self.draft.target.cwd() != next.cwd();
        if next.location().is_none() {
            self.hovered = None;
            if matches!(self.menu, Some(Menu::Picker(Control::Location, _))) {
                self.menu = None;
            }
        }
        self.draft.retarget(next, &self.editor.read(cx).value());
        if refresh {
            self.loading = None;
            self.model = None;
            self.catalog = Catalog::default();
            self.reload(cx);
        }
    }

    pub(crate) fn projects(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.sending.is_some() || self.draft.target.pane().is_some() {
            return;
        }
        if matches!(self.menu, Some(Menu::Add(..))) {
            self.focus(window, cx);
            return;
        }
        let picker = cx.new(|cx| {
            ProjectPicker::add_project(self.client.clone(), &self.draft.machine, window, cx)
        });
        self.watch_picker(&picker, window, cx);
        self.menu = Some(Menu::Add(cx.focus_handle(), picker));
        cx.notify();
    }

    pub(super) fn open_picker(
        &mut self,
        control: Control,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.sending.is_some() {
            return;
        }
        let Some(target) = self.draft.target.picker(control) else {
            return;
        };
        let picker = cx.new(|cx| {
            ProjectPicker::open(self.client.clone(), &self.draft.machine, target, window, cx)
        });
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
        matches!(&self.menu, Some(Menu::Add(_, active) | Menu::Picker(_, active)) if active == picker)
    }

    fn project_event(
        &mut self,
        picker: &Entity<ProjectPicker>,
        event: &ProjectEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.is_current(picker) {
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
        if self.draft.target.pane().is_some() {
            return;
        }
        cx.on_focus_in(&self.focus, window, |this, _, cx| {
            if this.menu.is_none()
                && this.loading.is_none()
                && this.resolving.is_none()
                && this.sending.is_none()
                && let Some(project) = this.draft.target.selection()
            {
                this.resolve_directory(project.clone(), cx);
            }
        })
        .detach();
        cx.on_focus_out(&self.focus, window, |this, _, _, cx| this.close_picker(cx))
            .detach();
        cx.on_focus(&self.editor.focus_handle(cx), window, |this, _, cx| {
            this.close_picker(cx)
        })
        .detach();
    }

    pub(super) fn close_picker(&mut self, cx: &mut Context<Self>) {
        if matches!(self.menu, Some(Menu::Picker(..))) {
            self.menu = None;
            cx.notify();
        }
    }
}
