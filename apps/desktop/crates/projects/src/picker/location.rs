use std::ops::Range;

use desktop_core::Client;
use desktop_ui::{column, icon, row, run};
use gpui::{
    App, Context, Entity, EventEmitter, FocusHandle, Focusable, KeyDownEvent, Render, Role, Task,
    Window, div, prelude::*, px, uniform_list,
};
use gpui_component::{
    ActiveTheme as _, Disableable as _, Sizable as _,
    button::ButtonVariants as _,
    checkbox::Checkbox,
    input::{InputEvent, InputState},
    scroll::Scrollbar,
};
use gpui_kit_assets::IconName;

use crate::{
    ProjectEvent,
    setup::{self, Branch, Draft, Location},
    widgets::*,
};

pub(super) struct RunLocation {
    client: Client,
    draft: Draft,
    focus: FocusHandle,
    search: Entity<InputState>,
    panel: Panel,
    error: Option<String>,
}

enum Panel {
    Options,
    Branches {
        rows: Vec<Branch>,
        matches: Matches,
        loading: Option<Task<()>>,
    },
    Saving {
        _task: Task<()>,
    },
}

impl EventEmitter<ProjectEvent> for RunLocation {}

impl RunLocation {
    pub fn new(client: Client, draft: Draft, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let search = field("Search branches", window, cx);
        cx.subscribe_in(&search, window, Self::on_input).detach();
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        Self {
            client,
            draft,
            focus,
            search,
            panel: Panel::Options,
            error: None,
        }
    }

    fn select(&mut self, location: Location, cx: &mut Context<Self>) {
        if !matches!(self.panel, Panel::Options) {
            return;
        }
        self.draft.choose_location(location);
        self.error = None;
        cx.notify();
    }

    fn confirm(&mut self, cx: &mut Context<Self>) {
        if !matches!(self.panel, Panel::Options) {
            return;
        }
        let selection = self.draft.selection();
        let Some(changes) = self.draft.changes() else {
            cx.emit(ProjectEvent::Selected(Some(selection)));
            return;
        };

        let client = self.client.clone();
        let id = selection.id.clone();
        self.error = None;
        let task = run(
            cx,
            async move { changes.save(&client, &id).await },
            move |this, result, cx| {
                this.panel = Panel::Options;
                match result {
                    Ok(project) => {
                        cx.emit(ProjectEvent::Changed);
                        if selection.new_worktree && !project.is_git() {
                            this.error = Some("The project is no longer a Git repository. Choose the project directory.".into());
                        } else {
                            cx.emit(ProjectEvent::Selected(Some(selection)));
                        }
                    }
                    Err(err) => this.error = Some(err.to_string()),
                }
            },
        );
        self.panel = Panel::Saving { _task: task };
        cx.notify();
    }

    fn show_branches(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.draft.new_worktree() || matches!(self.panel, Panel::Saving { .. }) {
            return;
        }
        if matches!(self.panel, Panel::Options) {
            self.search
                .update(cx, |input, cx| input.set_value("", window, cx));
        }
        focus(&self.search, window, cx);
        let client = self.client.clone();
        let id = self.draft.project.id.clone();
        self.error = None;
        let task = run(
            cx,
            async move { setup::branches(&client, &id).await },
            |this, result, cx| {
                let Panel::Branches {
                    rows,
                    matches,
                    loading,
                } = &mut this.panel
                else {
                    return;
                };
                *loading = None;
                match result {
                    Ok(branches) => {
                        *rows = branches;
                        *matches = Matches::new(
                            rows.iter().map(|b| b.base.display()),
                            &this.search.read(cx).value(),
                        );
                        if let Some(index) = rows
                            .iter()
                            .position(|branch| Some(&branch.base) == this.draft.base())
                        {
                            matches.highlight(index);
                        }
                    }
                    Err(err) => this.error = Some(err.to_string()),
                }
            },
        );
        self.panel = Panel::Branches {
            rows: vec![],
            matches: Matches::default(),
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
                window.focus(&self.focus, cx);
                cx.notify();
            }
        }
    }

    fn pick(&mut self, index: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Panel::Branches { rows, .. } = &self.panel else {
            return;
        };
        if let Some(branch) = rows.get(index) {
            self.draft.pick_base(branch.base.clone());
            self.back(window, cx);
        }
    }

    fn on_input(
        &mut self,
        input: &Entity<InputState>,
        event: &InputEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Panel::Branches { matches, .. } = &mut self.panel else {
            return;
        };
        match event {
            InputEvent::Change => {
                matches.filter(&input.read(cx).value());
                cx.notify();
            }
            InputEvent::PressEnter { .. } => {
                if let Some(index) = matches.active() {
                    self.pick(index, window, cx);
                }
            }
            _ => {}
        }
    }

    fn on_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if event.keystroke.modifiers.modified() || self.search.read(cx).is_composing() {
            return;
        }
        match event.keystroke.key.as_str() {
            "escape" => self.back(window, cx),
            "enter" if !event.is_held && self.focus.is_focused(window) => self.confirm(cx),
            "up" | "down" => {
                let down = event.keystroke.key == "down";
                match &mut self.panel {
                    Panel::Branches { matches, .. } => matches.navigate(down),
                    Panel::Options => self.select(
                        if down {
                            Location::NewWorktree
                        } else {
                            Location::ProjectDirectory
                        },
                        cx,
                    ),
                    Panel::Saving { .. } => {}
                }
                cx.notify();
            }
            _ => return,
        }
        cx.stop_propagation();
    }

    fn option(&self, location: Location, cx: &Context<Self>) -> impl IntoElement {
        let (image, title) = match location {
            Location::ProjectDirectory => (IconName::Folder, "Project directory"),
            Location::NewWorktree => (IconName::GitBranchPlus, "New worktree"),
        };
        let selected = self.draft.location == location;
        option_row(title, px(34.), title.into(), selected, cx)
            .child(icon(image, 16.))
            .child(title)
            .child(div().flex_1())
            .when(selected, |view| {
                view.child(icon(IconName::Check, 15.).text_color(cx.theme().primary))
            })
            .on_click(cx.listener(move |this, _, _, cx| this.select(location, cx)))
    }

    fn options(&self, cx: &Context<Self>) -> impl IntoElement {
        let draft = &self.draft;
        let busy = matches!(self.panel, Panel::Saving { .. });
        let changes = draft.changes();
        let title = if changes.is_some() {
            "Save & Select"
        } else {
            "Select"
        };
        let help = if changes
            .as_ref()
            .is_some_and(|changes| changes.changes_base())
        {
            "Saving changes the base branch for future worktrees in this project."
        } else {
            "The worktree will be created when you send your first message."
        };
        sheet()
            .child(
                column()
                    .gap_1()
                    .child(heading(draft.project.name.clone()).truncate())
                    .child(caption(draft.project.path().to_owned(), cx).truncate()),
            )
            .child(
                column()
                    .gap(px(5.))
                    .child(caption("Run location", cx))
                    .child(
                        card(cx)
                            .p(px(4.))
                            .id("locations")
                            .role(Role::ListBox)
                            .aria_label("Run location")
                            .child(self.option(Location::ProjectDirectory, cx))
                            .child(self.option(Location::NewWorktree, cx)),
                    ),
            )
            .when(draft.new_worktree(), |view| {
                view.child(
                    column()
                        .gap(px(6.))
                        .child(
                            row().justify_between().gap_2().child("Base branch").child(
                                button("base-branch", "")
                                    .ghost()
                                    .disabled(busy)
                                    .child(
                                        div().max_w(px(240.)).truncate().child(draft.base_label()),
                                    )
                                    .child(icon(IconName::ChevronsUpDown, 13.))
                                    .accessibility_label("Base branch")
                                    .tooltip(draft.base_label())
                                    .on_click(cx.listener(|this, _, window, cx| {
                                        this.show_branches(window, cx)
                                    })),
                            ),
                        )
                        .child(caption(help, cx)),
                )
            })
            .when(draft.location_changed(), |view| {
                view.child(
                    Checkbox::new("remember-location")
                        .label("Remember this run location for this project")
                        .small()
                        .checked(draft.remember)
                        .disabled(busy)
                        .on_change(cx.listener(|this, checked, _, cx| {
                            this.draft.remember = *checked;
                            cx.notify();
                        })),
                )
            })
            .when_some(self.error.as_ref(), |view, message| {
                view.child(error(message, cx))
            })
            .child(
                row()
                    .mt(gpui::auto())
                    .flex_none()
                    .justify_between()
                    .child(
                        button("location-back", "Back")
                            .disabled(busy)
                            .on_click(cx.listener(|this, _, window, cx| this.back(window, cx))),
                    )
                    .child(
                        button("select-project", title)
                            .primary()
                            .loading(busy)
                            .disabled(busy)
                            .on_click(cx.listener(|this, _, _, cx| this.confirm(cx))),
                    ),
            )
    }

    fn branch_list(&self, matches: &Matches, cx: &Context<Self>) -> impl IntoElement {
        let list = uniform_list(
            "remote-branches",
            matches.len(),
            cx.processor(|this, range: Range<usize>, _, cx| {
                let Panel::Branches { rows, matches, .. } = &this.panel else {
                    return vec![];
                };
                range
                    .filter_map(|i| matches.row(i))
                    .map(|index| {
                        let branch = &rows[index];
                        let name = branch.base.display();
                        let checked = Some(&branch.base) == this.draft.base();
                        option_row(
                            ("branch", index),
                            px(30.),
                            name.clone(),
                            matches.active() == Some(index),
                            cx,
                        )
                        .child(icon(IconName::GitBranch, 14.))
                        .child(div().flex_1().truncate().child(name))
                        .when(branch.is_default, |row| row.child(caption("Default", cx)))
                        .when(checked, |row| {
                            row.child(icon(IconName::Check, 14.).text_color(cx.theme().primary))
                        })
                        .on_click(
                            cx.listener(move |this, _, window, cx| this.pick(index, window, cx)),
                        )
                    })
                    .collect()
            }),
        )
        .track_scroll(&matches.scroll)
        .size_full();
        div()
            .relative()
            .id("branch-results")
            .role(Role::ListBox)
            .aria_label("Remote branches")
            .flex_1()
            .min_h_0()
            .overflow_hidden()
            .child(list)
            .child(Scrollbar::vertical(&matches.scroll))
    }

    fn branches(
        &self,
        rows: &[Branch],
        matches: &Matches,
        loading: bool,
        cx: &Context<Self>,
    ) -> impl IntoElement {
        let empty = if rows.is_empty() {
            "No remote branches"
        } else {
            "No matching branches"
        };
        let missing = self
            .draft
            .base()
            .filter(|base| !rows.iter().any(|b| &b.base == *base));
        sheet()
            .child(heading("Base branch"))
            .child(search(&self.search, cx).aria_label("Search branches"))
            .when(loading, |view| view.child(spinner("Loading branches…", cx)))
            .when_some(self.error.as_ref(), |view, message| {
                view.child(error(message, cx))
            })
            .when(!loading && self.error.is_none(), |view| {
                view.when_some(missing, |view, base| {
                    view.child(caption(format!("{} · Unavailable", base.display()), cx).truncate())
                })
                .when(matches.len() == 0, |view| {
                    view.child(caption(empty, cx).text_center())
                })
                .when(matches.len() > 0, |view| {
                    view.child(self.branch_list(matches, cx))
                })
            })
            .child(
                row()
                    .mt(gpui::auto())
                    .flex_none()
                    .justify_between()
                    .child(
                        button("branch-reload", "Reload Branches")
                            .disabled(loading)
                            .on_click(
                                cx.listener(|this, _, window, cx| this.show_branches(window, cx)),
                            ),
                    )
                    .child(
                        button("branch-cancel", "Cancel")
                            .on_click(cx.listener(|this, _, window, cx| this.back(window, cx))),
                    ),
            )
    }
}

impl Focusable for RunLocation {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        match self.panel {
            Panel::Branches { .. } => self.search.focus_handle(cx),
            _ => self.focus.clone(),
        }
    }
}

impl Render for RunLocation {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let body = match &self.panel {
            Panel::Branches {
                rows,
                matches,
                loading,
            } => self
                .branches(rows, matches, loading.is_some(), cx)
                .into_any_element(),
            _ => self.options(cx).into_any_element(),
        };
        column()
            .size_full()
            .track_focus(&self.focus)
            .capture_key_down(cx.listener(Self::on_key))
            .child(body)
    }
}
