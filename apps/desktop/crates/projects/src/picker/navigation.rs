use std::rc::Rc;

use gpui::{App, Context, Entity, Focusable, Window, prelude::*};
use gpui_component::input::{InputEvent, InputState};

use super::{
    AddEvent, Entry, Page, Peers, ProjectPicker,
    add::AddProject,
    choices::{Action, Pick},
    location::{Options, RunLocation},
};
use crate::{
    AddProjectTarget, ManageProjects, MissingCheckout, ProjectEvent, ProjectPreferences, Selection,
    catalog::Project,
    menu::{Command, MenuHost, Target},
    setup::Draft,
    widgets::focus,
};

impl ProjectPicker {
    pub(super) fn on_input(
        &mut self,
        input: &Entity<InputState>,
        event: &InputEvent,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if matches!(self.page, Page::Projects) && matches!(event, InputEvent::Change) {
            self.choices.filter(&input.read(cx).value());
            cx.notify();
        }
    }

    pub(super) fn hover(
        &mut self,
        target: Target,
        inside: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.parked_pointer == Some(window.mouse_position()) {
            return;
        }
        self.parked_pointer = None;
        self.choices.star_focused = false;
        self.choices.matches.hover(target, inside);
        cx.notify();
    }

    pub(super) fn toggle(&mut self, key: &str, window: &mut Window, cx: &mut Context<Self>) {
        let query = self.search.read(cx).value();
        let prefs = cx.global_mut::<ProjectPreferences>();
        self.choices.toggle(key, prefs, &query);
        self.parked_pointer = Some(window.mouse_position());
        focus(&self.search, window, cx);
        cx.emit(ProjectEvent::Changed);
        cx.notify();
    }

    pub(super) fn pick(&mut self, index: usize, window: &mut Window, cx: &mut Context<Self>) {
        if !self.routes.current.live() || !matches!(self.page, Page::Projects) {
            return;
        }
        let Some(choice) = self.choices.rows.get(index) else {
            return;
        };
        let missing = match choice.pick(self.machine_id(), cx.global::<ProjectPreferences>()) {
            Some(Pick::Project(draft)) => return self.use_project(draft, window, cx),
            Some(Pick::NoProject) => return self.selected(None, cx),
            Some(Pick::Folder(project)) => MissingCheckout::from_peer(&self.routes, &project),
            Some(Pick::Missing(missing)) => Some(missing),
            None => None,
        };
        if let Some(missing) = missing {
            cx.emit(missing);
        } else {
            self.error = Some("This project is unavailable. Reload projects to try again.".into());
            cx.notify();
        }
    }

    pub(super) fn selected(&self, selection: Option<Selection>, cx: &mut Context<Self>) {
        if !self.routes.current.live() {
            return;
        }
        cx.global_mut::<ProjectPreferences>().remember_selection(
            self.machine_id(),
            selection.as_ref(),
            &self.catalog,
        );
        cx.emit(ProjectEvent::Selected(selection));
    }

    pub(super) fn use_project(
        &mut self,
        mut draft: Draft,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if draft.project.is_git() && draft.project.repository().is_some() {
            if self.entry.shows_projects()
                && self.error.is_none()
                && !matches!(self.peers, Peers::Loaded { .. })
                && self.routes.projects().has_peers()
            {
                self.page = Page::Preparing(Box::new(draft));
                window.focus(&self.opening_focus, cx);
                self.load_peers(window, cx);
                cx.notify();
                return;
            }
            if let Some(shared) = self.catalog.shared_location(&draft.project) {
                draft.choose_location(shared);
            }
        }
        if !draft.project.is_git() || !self.combined() {
            self.selected(Some(draft.selection()), cx);
            return;
        }
        draft.link(&self.catalog);
        self.show_location(Options::new(draft, false), window, cx);
    }

    pub(super) fn show_location(
        &mut self,
        options: Options,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let location = cx.new(|cx| RunLocation::new(self.routes.projects(), options, window, cx));
        cx.subscribe(&location, |this, sender, missing: &MissingCheckout, cx| {
            if matches!(&this.page, Page::Location(page) if page == &sender)
                && this.routes.current.live()
            {
                cx.emit(missing.clone());
            }
        })
        .detach();
        cx.subscribe(&location, |this, sender, project: &Project, cx| {
            if !matches!(&this.page, Page::Location(page) if page == &sender) {
                return;
            }
            Rc::make_mut(&mut this.catalog).update(project);
            cx.emit(ProjectEvent::Changed);
        })
        .detach();
        cx.subscribe(&location, |this, sender, event: &ManageProjects, cx| {
            if matches!(&this.page, Page::Location(page) if page == &sender) {
                cx.emit(event.clone())
            }
        })
        .detach();
        cx.subscribe_in(
            &location,
            window,
            |this, sender, event: &ProjectEvent, window, cx| {
                if !matches!(&this.page, Page::Location(page) if page == sender) {
                    return;
                }
                match event {
                    ProjectEvent::Close if this.combined() => this.show_list(window, cx),
                    ProjectEvent::Selected(selection) => this.selected(selection.clone(), cx),
                    _ => cx.emit(event.clone()),
                }
            },
        )
        .detach();
        self.page = Page::Location(location);
        cx.notify();
    }

    pub(super) fn footer_action(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.combined() {
            cx.emit(ManageProjects { project_id: None });
        } else {
            self.add(window, cx);
        }
    }

    pub(super) fn emit_add_target(&self, cx: &mut Context<Self>) {
        if self.routes.current.live() && self.routes.current.name.is_some() {
            cx.emit(AddProjectTarget {
                machine_id: self.machine_id().into(),
            });
        }
    }

    pub(super) fn add(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.routes.current.live() {
            return;
        }
        if matches!(self.peers, Peers::Loading { .. }) {
            self.peers = Peers::Unloaded;
        }
        if self.error.is_some() {
            self.reload(window, cx);
        }
        let mut target = self.routes.current.clone();
        if target.id.is_none() {
            target.id = self
                .catalog
                .projects
                .first()
                .and_then(|p| p.machine())
                .map(str::to_owned);
        }
        let add = cx.new(|cx| {
            AddProject::new(
                target,
                self.routes.choices(),
                self.loading.is_none().then(|| self.catalog.clone()),
                window,
                cx,
            )
        });
        self.show_add(add, window, cx);
    }

    pub(super) fn show_add(
        &mut self,
        add: Entity<AddProject>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        cx.subscribe_in(&add, window, Self::on_add).detach();
        let mut recent = add.read(cx).is_recent();
        cx.observe(&add, move |_, add, cx| {
            let next = add.read(cx).is_recent();
            if recent != next {
                recent = next;
                cx.notify();
            }
        })
        .detach();
        self.page = Page::Add(add);
        cx.notify();
    }

    fn on_add(
        &mut self,
        sender: &Entity<AddProject>,
        event: &AddEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !matches!(&self.page, Page::Add(page) if page == sender) || !self.routes.current.live() {
            return;
        }
        match event {
            AddEvent::Cancel if matches!(self.entry, Entry::AddProject { .. }) => {
                cx.emit(ProjectEvent::Close)
            }
            AddEvent::Cancel => self.show_list(window, cx),
            AddEvent::ReloadProjects => self.reload(window, cx),
            AddEvent::Target(route) => {
                if !sender.read(cx).ready_for_action() || !self.routes.select(route) {
                    return;
                }
                self.pending = None;
                self.reset(window, cx);
                self.emit_add_target(cx);
            }
            AddEvent::Added(project) => {
                if self.loading.is_some() && self.combined() {
                    self.reload(window, cx);
                }
                self.page = Page::Projects;
                let added = Rc::make_mut(&mut self.catalog).adopt(project);
                if let Entry::AddProject { added_id } = &mut self.entry {
                    *added_id = added.then(|| project.id.clone());
                }
                if self.combined() {
                    self.reindex(cx);
                }
                cx.emit(ProjectEvent::Changed);
                self.use_project(Draft::new(project.clone()), window, cx);
            }
        }
    }

    fn show_list(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.page = Page::Projects;
        self.reindex(cx);
        self.load_peers(window, cx);
        focus(&self.search, window, cx);
        cx.notify();
    }
}

impl MenuHost for ProjectPicker {
    fn composing(&self, cx: &App) -> bool {
        self.search.read(cx).is_composing()
    }

    fn command(&mut self, command: Command, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if command != Command::Dismiss
            && (!matches!(self.page, Page::Projects)
                || !self.search.focus_handle(cx).is_focused(window))
        {
            return false;
        }
        self.parked_pointer = Some(window.mouse_position());
        match self.choices.command(command) {
            Action::Dismiss => cx.emit(ProjectEvent::Close),
            Action::Pick(index) => self.pick(index, window, cx),
            Action::Favorite(index) => {
                self.toggle(&self.choices.rows[index].key.clone(), window, cx)
            }
            Action::Footer => self.footer_action(window, cx),
            Action::Handled => {}
            Action::Pass => return false,
        }
        true
    }
}
