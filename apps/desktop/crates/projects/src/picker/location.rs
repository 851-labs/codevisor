mod branches;
mod options;
mod view;

use anyhow::Context as _;
use desktop_core::navigation::{DefaultChange, WorktreeBase};
use desktop_ui::project_defaults::{Edit, Member};
use desktop_ui::{run, run_in};
use gpui::{
    App, Context, Entity, EventEmitter, FocusHandle, Focusable, Pixels, Point, Task, Window,
};
use gpui_component::input::{InputEvent, InputState};

use self::{
    branches::Branches,
    options::{Action, Subject},
};
use crate::{
    ManageProjects, MissingCheckout, ProjectEvent, ProjectPreferences,
    catalog::Project,
    menu::{Command, MenuHost, Target},
    routes::ProjectRoutes,
    setup::Location,
    widgets::{field, focus},
};
pub(super) use options::Options;

pub(super) struct RunLocation {
    routes: ProjectRoutes,
    options: Options,
    search: Entity<InputState>,
    branch_search: Entity<InputState>,
    panel: Panel,
    error: Option<String>,
    parked_pointer: Option<Point<Pixels>>,
}

enum Panel {
    Options,
    Branches {
        choices: Branches,
        loading: Option<Task<()>>,
    },
    Saving {
        _task: Task<()>,
    },
}

impl EventEmitter<ProjectEvent> for RunLocation {}
impl EventEmitter<Project> for RunLocation {}
impl EventEmitter<ManageProjects> for RunLocation {}
impl EventEmitter<MissingCheckout> for RunLocation {}

impl RunLocation {
    pub fn new(
        routes: ProjectRoutes,
        options: Options,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let search = field("Search", window, cx);
        let branch_search = field("Search branches", window, cx);
        cx.subscribe_in(&search, window, Self::on_input).detach();
        cx.subscribe_in(&branch_search, window, Self::on_input)
            .detach();
        focus(&search, window, cx);
        Self {
            routes,
            options,
            search,
            branch_search,
            panel: Panel::Options,
            error: None,
            parked_pointer: None,
        }
    }

    fn saving(&self) -> bool {
        matches!(self.panel, Panel::Saving { .. })
    }

    fn select(&mut self, location: Location, window: &mut Window, cx: &mut Context<Self>) {
        if !matches!(self.panel, Panel::Options) {
            return;
        }
        self.error = None;
        focus(&self.search, window, cx);
        if self.options.choose(location) == Action::Confirm {
            self.confirm(window, cx);
        }
        cx.notify();
    }

    fn saved_defaults(&self, draft: &crate::setup::Draft) -> Option<Edit> {
        let members = draft
            .members()
            .filter(|member| member.is_git())
            .map(|member| {
                Some(Member {
                    connection: self.routes.checked(member.machine()?).ok()?.connection_id(),
                    project: member.id.clone(),
                    repository: member.repository()?.into(),
                    folder: member.folder_id()?.into(),
                    path: member.path().into(),
                })
            })
            .collect::<Option<Vec<_>>>()?;
        let mut changes = Vec::new();
        if draft.changes_base() {
            changes.push(DefaultChange::WorktreeBase(Some(WorktreeBase {
                remote: draft.base().remote.clone(),
                branch: draft.base().branch.clone(),
            })));
        }
        if draft.remember && draft.location_changed() {
            changes.push(DefaultChange::DefaultRunLocation(
                draft.location.key().into(),
            ));
        }
        (!changes.is_empty() && !members.is_empty()).then_some(Edit::Saved { members, changes })
    }

    fn confirm(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !matches!(self.panel, Panel::Options) {
            return;
        }
        let Some(draft) = self.options.draft().filter(|d| d.changes().is_some()) else {
            return self.finish(cx);
        };

        self.error = None;
        let defaults = self.saved_defaults(draft);
        let task = run_in(
            window,
            cx,
            draft.clone().save(self.routes.clone()),
            move |this, result, window, cx| {
                this.panel = Panel::Options;
                let result = result.and_then(|saved| {
                    for project in saved.confirmed {
                        let machine = project.machine().context("Missing checkout machine.")?;
                        this.routes.checked(machine)?;
                        this.options.record(project.clone())?;
                        if saved.error.is_some()
                            && this.options.draft().is_some_and(|draft| draft.remember)
                        {
                            cx.global_mut::<ProjectPreferences>()
                                .remember_default(&project);
                        }
                        cx.emit(project);
                    }
                    Ok(saved.error)
                });
                this.error = result.unwrap_or_else(|err| Some(err.to_string()));
                if this.error.is_none() {
                    if let Some(defaults) = defaults {
                        defaults.submit(cx);
                    }
                    this.finish(cx);
                } else {
                    if this.options.direct {
                        this.options.matches.highlight(Target::Footer);
                    }
                    focus(&this.search, window, cx);
                }
            },
        );
        self.panel = Panel::Saving { _task: task };
        cx.notify();
    }

    fn finish(&self, cx: &mut Context<Self>) {
        if let Some(draft) = self.options.draft().filter(|draft| draft.remember) {
            let prefs = cx.global_mut::<ProjectPreferences>();
            for member in draft.members() {
                prefs.remember_default(member);
            }
        }
        match &self.options.subject {
            Subject::Pending(missing, _) => cx.emit(missing.clone()),
            Subject::Project(draft) => cx.emit(ProjectEvent::Selected(Some(draft.selection()))),
        }
    }

    fn manage(&self, cx: &mut Context<Self>) {
        if matches!(self.panel, Panel::Options) {
            let project_id = match &self.options.subject {
                Subject::Project(draft) => Some(draft.project.id.clone()),
                Subject::Pending(missing, Some(_)) => Some(format!("repo|{}", missing.repo_key)),
                Subject::Pending(_, None) => None,
            };
            cx.emit(ManageProjects { project_id });
        }
    }

    fn show_branches(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(draft) = self.options.draft() else {
            return;
        };
        if !draft.new_worktree() || self.saving() {
            return;
        }
        if matches!(self.panel, Panel::Options) {
            self.branch_search
                .update(cx, |input, cx| input.set_value("", window, cx));
        }
        focus(&self.branch_search, window, cx);
        let routes = self.routes.clone();
        let checkouts = draft.branch_checkouts();
        let base = draft.base().clone();
        self.error = None;
        let task = run(
            cx,
            async move { branches::Listing::load(&routes, checkouts).await },
            move |this, result, cx| {
                let Panel::Branches { choices, loading } = &mut this.panel else {
                    return;
                };
                *loading = None;
                let query = this.branch_search.read(cx).value();
                *choices = match result {
                    Ok(listing) => {
                        this.error = listing.error;
                        Branches::new(listing.branches, &base, &query)
                    }
                    Err(err) => {
                        this.error = Some(err.to_string());
                        Branches::failed(&query)
                    }
                };
            },
        );
        self.panel = Panel::Branches {
            choices: Branches::default(),
            loading: Some(task),
        };
        cx.notify();
    }

    fn back(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match self.panel {
            Panel::Options => cx.emit(ProjectEvent::Close),
            Panel::Saving { .. } => {}
            Panel::Branches { .. } => {
                self.panel = Panel::Options;
                self.error = None;
                focus(&self.search, window, cx);
                cx.notify();
            }
        }
    }

    fn pick(&mut self, index: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Panel::Branches { choices, .. } = &self.panel else {
            return;
        };
        if let Some(branch) = choices.rows.get(index)
            && let Subject::Project(draft) = &mut self.options.subject
        {
            draft.pick_base(branch.base.clone());
            self.back(window, cx);
        }
    }

    fn on_input(
        &mut self,
        input: &Entity<InputState>,
        event: &InputEvent,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !matches!(event, InputEvent::Change) {
            return;
        }
        let query = input.read(cx).value();
        match &mut self.panel {
            Panel::Branches { choices, .. } if input == &self.branch_search => {
                choices.matches.filter(&query)
            }
            Panel::Options if input == &self.search => self.options.matches.filter(&query),
            _ => return,
        }
        cx.notify();
    }

    fn hover(&mut self, target: Target, inside: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.parked_pointer == Some(window.mouse_position()) {
            return;
        }
        self.parked_pointer = None;
        match &mut self.panel {
            Panel::Branches { choices, .. } => choices.matches.hover(target, inside),
            Panel::Options => self.options.matches.hover(target, inside),
            Panel::Saving { .. } => return,
        }
        cx.notify();
    }

    fn accept(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match &self.panel {
            Panel::Options => match self.options.accept() {
                Action::Confirm => self.confirm(window, cx),
                Action::Manage if self.error.is_some() => self.confirm(window, cx),
                Action::Manage => self.manage(cx),
                Action::Branches => self.show_branches(window, cx),
                Action::Stay => {}
            },
            Panel::Branches { choices, .. } => match choices.matches.target() {
                Some(Target::Row(index)) => self.pick(index, window, cx),
                Some(Target::Footer) => self.show_branches(window, cx),
                None => {}
            },
            Panel::Saving { .. } => {}
        }
    }

    fn input(&self) -> &Entity<InputState> {
        match self.panel {
            Panel::Branches { .. } => &self.branch_search,
            _ => &self.search,
        }
    }

    #[cfg(feature = "ui-frames")]
    pub(super) fn frame_search(
        &self,
        project: &Project,
        selection: &crate::Selection,
    ) -> anyhow::Result<&Entity<InputState>> {
        anyhow::ensure!(
            matches!(self.panel, Panel::Options)
                && self.options.direct
                && self.error.is_none()
                && matches!(&self.options.subject, Subject::Project(draft)
                    if draft.project.same_project(project)
                        && draft.selection() == *selection
                        && !draft.remember
                        && draft.changes().is_none())
                && self
                    .options
                    .rows()
                    .map(|(_, location)| location)
                    .eq([Location::ProjectDirectory, Location::NewWorktree]),
            "The run-location menu changed during capture."
        );
        Ok(&self.search)
    }
}

impl MenuHost for RunLocation {
    fn composing(&self, cx: &App) -> bool {
        self.input().read(cx).is_composing()
    }

    fn command(&mut self, command: Command, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if command != Command::Dismiss && !self.focus_handle(cx).is_focused(window) {
            return false;
        }
        self.parked_pointer = Some(window.mouse_position());
        match command {
            Command::Dismiss => self.back(window, cx),
            Command::Accept => self.accept(window, cx),
            Command::Move(movement) => match &mut self.panel {
                Panel::Branches { choices, .. } => choices.matches.navigate(movement),
                Panel::Options => self.options.navigate(movement),
                Panel::Saving { .. } => {}
            },
            _ => return false,
        }
        true
    }
}

impl Focusable for RunLocation {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        self.input().focus_handle(cx)
    }
}
