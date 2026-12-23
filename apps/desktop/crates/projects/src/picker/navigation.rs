use std::rc::Rc;

use gpui::{App, Context, Entity, Focusable, Window, prelude::*};
use gpui_component::input::{InputEvent, InputState};

use super::{
    AddEvent, Entry, Page, ProjectPicker, add::AddProject, choices::Action, location::RunLocation,
};
use crate::{
    ManageProjects, PickerTarget, ProjectEvent, ProjectPreferences, Selection,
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
        self.choices.toggle(key, prefs, &self.catalog, &query);
        self.parked_pointer = Some(window.mouse_position());
        focus(&self.search, window, cx);
        cx.emit(ProjectEvent::Changed);
        cx.notify();
    }

    pub(super) fn pick(&mut self, index: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(choice) = self.choices.rows.get(index) else {
            return;
        };
        match choice.draft(
            &self.catalog,
            self.machine(),
            cx.global::<ProjectPreferences>(),
        ) {
            Some(draft) => self.use_project(draft, window, cx),
            None => self.selected(None, cx),
        }
    }

    fn selected(&self, selection: Option<Selection>, cx: &mut Context<Self>) {
        let remember_location =
            matches!(&self.page, Page::Location(menu) if menu.read(cx).remembers_location());
        cx.global_mut::<ProjectPreferences>().remember(
            self.machine(),
            selection.as_ref(),
            remember_location,
        );
        cx.emit(ProjectEvent::Selected(selection));
    }

    pub(super) fn use_project(
        &mut self,
        mut draft: Draft,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !draft.project.is_git()
            || matches!(
                self.entry,
                Entry::Menu(PickerTarget::Projects(_)) | Entry::AddProject
            )
        {
            self.selected(Some(draft.selection()), cx);
            return;
        }
        draft.link(&self.catalog);
        let direct = matches!(self.entry, Entry::Menu(PickerTarget::RunLocation(_)));
        let location =
            cx.new(|cx| RunLocation::new(self.client.clone(), draft, direct, window, cx));
        cx.subscribe(&location, |this, _, project: &Project, cx| {
            Rc::make_mut(&mut this.catalog).update(project);
            cx.emit(ProjectEvent::Changed);
        })
        .detach();
        cx.subscribe(&location, |_, _, event: &ManageProjects, cx| {
            cx.emit(event.clone())
        })
        .detach();
        cx.subscribe_in(
            &location,
            window,
            |this, _, event: &ProjectEvent, window, cx| match event {
                ProjectEvent::Close if this.combined() => this.show_list(window, cx),
                ProjectEvent::Selected(selection) => this.selected(selection.clone(), cx),
                _ => cx.emit(event.clone()),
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

    pub(super) fn add(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.error.is_some() {
            self.reload(window, cx);
        }
        let add = cx.new(|cx| {
            AddProject::new(
                self.client.clone(),
                self.machine
                    .clone()
                    .or_else(|| self.catalog.projects.first()?.machine().map(str::to_owned)),
                self.loading.is_none().then(|| self.catalog.clone()),
                window,
                cx,
            )
        });
        cx.subscribe_in(
            &add,
            window,
            |this, _, event: &AddEvent, window, cx| match event {
                AddEvent::Cancel if matches!(this.entry, Entry::AddProject) => {
                    cx.emit(ProjectEvent::Close)
                }
                AddEvent::Cancel => this.show_list(window, cx),
                AddEvent::ReloadProjects => this.reload(window, cx),
                AddEvent::Added(project) => {
                    if this.loading.is_some() && this.combined() {
                        this.reload(window, cx);
                    }
                    this.page = Page::Projects;
                    Rc::make_mut(&mut this.catalog).adopt(project);
                    if this.combined() {
                        this.reindex(cx);
                    }
                    cx.emit(ProjectEvent::Changed);
                    this.use_project(Draft::new(project.clone()), window, cx);
                }
            },
        )
        .detach();
        self.page = Page::Add(add);
        cx.notify();
    }

    fn show_list(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.page = Page::Projects;
        focus(&self.search, window, cx);
        cx.notify();
    }
}

impl MenuHost for ProjectPicker {
    fn composing(&self, cx: &App) -> bool {
        self.search.read(cx).is_composing()
    }

    fn command(&mut self, command: Command, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if matches!(self.page, Page::Opening) && command != Command::Dismiss {
            return false;
        }
        if !matches!(self.page, Page::Opening)
            && !self.search.focus_handle(cx).is_focused(window)
            && command != Command::Dismiss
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
