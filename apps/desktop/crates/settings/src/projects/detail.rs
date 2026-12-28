use super::*;
use desktop_ui::project_defaults::{Edit, OfflineCheckout, Status};
use gpui_component::{button::Button, label::Label, menu::DropdownMenu, tooltip::Tooltip};
use writes::Change;

pub(super) struct Detail {
    pub connection: desktop_core::ConnectionId,
    pub route: String,
    pub group: Option<Arc<Group>>,
    pub warnings: Vec<String>,
}

impl Screen for Detail {
    fn title(&self) -> Option<&str> {
        Some(&self.group.as_ref()?.primary().project.name)
    }

    fn body(&self, ui: &Ui) -> Div {
        let body = grouped::form().children(warning_rows(ui, &self.warnings));
        let Some(group) = &self.group else {
            if let Some(project) = listing::Offline::resolve(
                &self.route,
                project_defaults::catalog(self.connection, ui.cx),
            ) {
                let copies = project.copies.iter().collect::<Vec<_>>();
                let repository = project.repository().map(|repo| {
                    row()
                        .gap(px(10.))
                        .child("Repository")
                        .child(value("repository".into(), repo))
                });
                let rows = repository
                    .into_iter()
                    .chain(
                        copies
                            .iter()
                            .map(|copy| offline_row(None, &copies, copy, ui)),
                    )
                    .collect();
                return body.child(
                    ui.section(project.title(), rows)
                        .child(ui.note("Connect to a listed machine to edit this project.")),
                );
            }
            let back = Action::new(|pane, cx| {
                pane.history.forget_current();
                pane.show(SettingsTab::Projects, cx);
            });
            let unavailable = ui
                .line(
                    "Project Unavailable",
                    "This project may have been removed or its machine may be offline.",
                )
                .child(ui.button("back-projects", "Back to Projects", back));
            return body.child(ui.section("", vec![unavailable]));
        };

        let project = &group.primary().project;
        let repository = project.repo_url.as_deref().or(project.repo_key.as_deref());
        let git = group.git().next().is_some();
        let status = group.sync_status(ui.cx);
        let offline = group.offline_locations(status).collect::<Vec<_>>();
        let multiple = group.members.len() + offline.len() > 1;
        let differences = group.differences();
        let locations: Vec<Div> = group
            .members
            .iter()
            .enumerate()
            .map(|(index, checkout)| checkout.row(group, index, differences, ui).min_h(px(20.)))
            .chain(
                offline
                    .iter()
                    .map(|copy| offline_row(Some(group), &offline, copy, ui)),
            )
            .collect();
        body.when(git || repository.is_some(), |body| {
            body.child(project_section(
                ui,
                group,
                repository,
                git,
                differences,
                status,
            ))
        })
        .child(
            grouped::PROJECTS
                .section(
                    if multiple { "Machines" } else { "Location" },
                    locations,
                    ui.cx.theme(),
                )
                .when(!offline.is_empty(), |section| {
                    section
                        .child(ui.note("Delete only affects the connected locations listed above."))
                })
                .child(
                    ui.actions()
                        .mx(grouped::INSET)
                        .child(actions(ui, group, None)),
                ),
        )
    }
}

fn offline_row(
    group: Option<&Group>,
    copies: &[&OfflineCheckout],
    copy: &OfflineCheckout,
    ui: &Ui,
) -> Div {
    let duplicate = group
        .into_iter()
        .flat_map(|g| &g.members)
        .any(|c| c.machine.name().eq_ignore_ascii_case(&copy.name))
        || copies
            .iter()
            .any(|c| c.server != copy.server && c.name.eq_ignore_ascii_case(&copy.name));
    let name = if duplicate {
        format!("{} ({})", copy.name, copy.server)
    } else {
        copy.name.clone()
    };
    row()
        .gap(px(10.))
        .child(machine_icon(copy.icon.as_deref(), ui))
        .child(div().min_w_0().truncate().child(name))
        .child(ui.note("Offline").flex_shrink_0())
        .child(value(
            format!("offline|{}|{}", copy.server, copy.project),
            copy.path.clone(),
        ))
}

fn project_section(
    ui: &Ui,
    group: &Arc<Group>,
    repository: Option<&str>,
    git: bool,
    differences: Differences,
    status: Option<&Status>,
) -> Div {
    let mut rows = Vec::new();
    if let Some(repo) = repository {
        rows.push(
            row()
                .gap(px(10.))
                .child("Repository")
                .child(value("repository".into(), public_repo(repo))),
        );
    }
    if !git {
        return grouped::PROJECTS.card(rows, ui.cx.theme());
    }

    rows.push(
        ui.line("Base branch", "")
            .child(branches::Picker::new(group, ui))
            .when(group.chosen_base().is_some(), |line| {
                line.child(
                    ui.button("reset-base", "Reset", Change::Base(None).action(group))
                        .tooltip("Use origin/main"),
                )
            }),
    );
    if differences.base
        && let Some(base) = group.chosen_base()
    {
        let align = Change::Base(Some(base.clone())).action(group);
        rows.push(
            ui.line(
                "Checkouts use different base branches",
                format!("Use {} on all linked Git checkouts.", base.name()),
            )
            .child(ui.button("align-base", "Apply to All", align)),
        );
    }
    rows.push(run_location(ui, group, differences.location));
    if let Some(status) = status {
        if !status.conflicts.is_empty() {
            let ids = status.conflicts.clone();
            let dismiss = Action::new(move |_, cx| Edit::Cancel(ids.clone()).submit(cx));
            rows.push(ui.line("Couldn’t sync all project defaults","A checkout or its settings changed. Review the machines before applying changes again.")
                .child(ui.button("dismiss-project-conflict","Dismiss",dismiss)));
        }
        if status.saving {
            rows.push(ui.line(
                "Updating project defaults",
                "Checking reconnected machines.",
            ));
        } else if !status.waiting.is_empty() {
            let ids = status.waiting.clone();
            rows.push(
                ui.line(
                    "Waiting to sync project defaults",
                    "Changes will sync when both machines are connected.",
                )
                .child(ui.button(
                    "cancel-project-sync",
                    "Cancel Sync",
                    Action::new(move |_, cx| Edit::Cancel(ids.clone()).submit(cx)),
                )),
            );
        }
    }

    let note = if group.offline_locations(status).next().is_some() {
        "New worktrees start from the latest commit on the base branch. Saved defaults also apply to previously connected Git checkouts when they reconnect."
    } else if group.git().count() > 1 {
        "New worktrees start from the latest commit on the base branch. These settings apply to all listed Git checkouts."
    } else {
        "New worktrees start from the latest commit on the base branch."
    };
    column()
        .w_full()
        .flex_none()
        .gap(grouped::INSET)
        .child(grouped::PROJECTS.card(rows, ui.cx.theme()))
        .child(ui.note(note).mx(grouped::INSET))
}

#[derive(Clone, Copy, Default)]
pub(super) struct Differences {
    base: bool,
    location: bool,
}

impl Group {
    pub(super) fn differences(&self) -> Differences {
        let mut git = self.git();
        let Some(first) = git.next() else {
            return Differences::default();
        };
        let mut changes = Differences::default();
        for checkout in git {
            changes.base |= first.project.worktree_base != checkout.project.worktree_base;
            changes.location |= first.run_location() != checkout.run_location();
        }
        changes
    }
}

fn run_location(ui: &Ui, group: &Arc<Group>, mixed: bool) -> Div {
    let selected = group.run_location().unwrap_or("projectDirectory");
    let options = [
        ("Project directory", "projectDirectory"),
        ("New worktree", "newWorktree"),
    ];
    let title = if mixed {
        "Mixed"
    } else {
        options[usize::from(selected == "newWorktree")].0
    };
    let items = options
        .into_iter()
        .map(|(title, key)| {
            (
                title.to_owned(),
                !mixed && selected == key,
                Change::RunLocation(key).action(group),
            )
        })
        .collect();
    ui.line("Run new chats in", "").child(ui.named_menu(
        "run-location",
        title,
        "Run new chats in",
        items,
    ))
}

impl Checkout {
    fn run_location(&self) -> &str {
        self.project
            .default_run_location
            .as_deref()
            .unwrap_or("projectDirectory")
    }

    pub(super) fn different_defaults(&self, differences: Differences) -> Option<String> {
        if !self.location.is_git_repository {
            return None;
        }
        let base = differences.base.then(|| {
            self.project
                .worktree_base
                .as_ref()
                .map_or_else(|| "origin/main (default)".into(), model::Base::name)
        });
        let location = differences.location.then(|| {
            if self.run_location() == "newWorktree" {
                "New worktree"
            } else {
                "Project directory"
            }
        });
        match (base, location) {
            (Some(base), Some(location)) => Some(format!("{base} · {location}")),
            (None, Some(location)) => Some(location.to_owned()),
            (base, None) => base,
        }
    }

    fn row(&self, group: &Arc<Group>, index: usize, differences: Differences, ui: &Ui) -> Div {
        let multiple = group.members.len() > 1;
        let mut name = column()
            .min_w_0()
            .child(div().truncate().child(self.machine.name().to_owned()));
        if multiple && self.project.name != group.primary().project.name {
            name = name.child(ui.note(self.project.name.clone()).truncate());
        }
        if let Some(description) = self.different_defaults(differences) {
            name = name.child(
                ui.note(description.clone())
                    .id(format!("defaults-{}", self.route()))
                    .max_w(px(220.))
                    .truncate()
                    .tooltip(move |window, cx| Tooltip::new(description.clone()).build(window, cx)),
            );
        }
        let line = row()
            .gap(px(10.))
            .child(self.machine.icon(ui))
            .child(name)
            .child(value(self.route(), self.location.folder_path.clone()));
        if !multiple {
            return line.child(ui.button("rename", "Rename…", Change::rename(group, index)));
        }
        line.child(actions(ui, group, Some(index)))
    }
}

fn value(id: String, text: String) -> Div {
    div().flex_1().min_w_0().text_right().child(
        div()
            .id(id.clone())
            .truncate()
            .text_ellipsis_middle()
            .child(Label::new(text.clone()).id(id).selectable(true))
            .tooltip(move |window, cx| Tooltip::new(text.clone()).build(window, cx)),
    )
}

fn actions(ui: &Ui, group: &Arc<Group>, index: Option<usize>) -> gpui::AnyElement {
    let button = if let Some(index) = index {
        let checkout = &group.members[index];
        Button::new(format!("actions-{}", checkout.route()))
            .label("…")
            .accessibility_label(format!("Actions for {}", checkout.description()))
    } else {
        Button::new("delete-project")
            .w(px(74.))
            .h(px(24.))
            .rounded(px(6.))
            .bg(ui.cx.theme().danger.opacity(0.24))
            .label("Delete…")
            .tooltip("Delete this project from Codevisor")
            .text_color(ui.cx.theme().danger)
    };
    let rename = index.map(|i| ui.context_item("Rename…", Change::rename(group, i)));
    let remove = ui.context_item("Delete Project", Change::delete(group, index, false));
    let erase = ui.context_item(
        "Delete Project and Files",
        Change::delete(group, index, true),
    );
    button
        .small()
        .compact()
        .ghost()
        .disabled(ui.busy())
        .dropdown_menu_with_anchor(gpui::Anchor::TopRight, move |menu, _, _| {
            menu.when_some(rename.as_ref(), |menu, rename| {
                menu.item(rename()).separator()
            })
            .item(remove().danger())
            .item(erase().danger())
        })
        .into_any_element()
}
