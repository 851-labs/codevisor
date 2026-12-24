use super::*;
use gpui_component::{button::Button, label::Label, menu::DropdownMenu, tooltip::Tooltip};
use writes::Change;

pub(super) struct Detail {
    pub group: Option<Arc<Group>>,
    pub warnings: Vec<String>,
}

impl Screen for Detail {
    fn title(&self) -> Option<&str> {
        Some(&self.group.as_ref()?.primary().project.name)
    }

    fn body(&self, ui: &Ui) -> Div {
        let body = ui.stack().children(warning_rows(ui, &self.warnings));
        let Some(group) = &self.group else {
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
        let multiple = group.members.len() > 1;
        let locations = group
            .members
            .iter()
            .enumerate()
            .map(|(index, checkout)| checkout.row(group, index, ui))
            .collect();
        body.when(git || repository.is_some(), |body| {
            body.child(project_section(ui, group, repository, git))
        })
        .child(
            ui.section(if multiple { "Machines" } else { "Location" }, locations)
                .child(ui.actions().child(actions(ui, group, None))),
        )
    }
}

fn project_section(ui: &Ui, group: &Arc<Group>, repository: Option<&str>, git: bool) -> Div {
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
        return ui.section("", rows);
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
    if let Some(base) = group.chosen_base()
        && group
            .git()
            .any(|c| c.project.worktree_base.as_ref() != Some(base))
    {
        let align = Change::Base(Some(base.clone())).action(group);
        rows.push(
            ui.line(
                "Checkouts use different base branches",
                format!("Use {} on all listed Git checkouts.", base.name()),
            )
            .child(ui.button("align-base", "Apply to All", align)),
        );
    }
    rows.push(run_location(ui, group));
    let note = if group.git().count() > 1 {
        "New worktrees start from the latest commit on the base branch. These settings apply to all listed Git checkouts."
    } else {
        "New worktrees start from the latest commit on the base branch."
    };
    ui.section("", rows).child(ui.note(note))
}

fn run_location(ui: &Ui, group: &Arc<Group>) -> Div {
    let selected = group.run_location().unwrap_or("projectDirectory");
    let mixed = group.git().any(|c| {
        c.project
            .default_run_location
            .as_deref()
            .unwrap_or("projectDirectory")
            != selected
    });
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
    fn row(&self, group: &Arc<Group>, index: usize, ui: &Ui) -> Div {
        let multiple = group.members.len() > 1;
        let mut name = column()
            .min_w_0()
            .child(div().truncate().child(self.machine.name().to_owned()));
        if multiple && self.project.name != group.primary().project.name {
            name = name.child(ui.note(self.project.name.clone()).truncate());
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
