use super::{Editor, Operation, Target};
use crate::{
    BotEvent,
    conversation::Bot,
    projects::{self, AddProject, Project},
    sheet,
};
use desktop_ui::{column, icon, muted, row, run};
use gpui::{Anchor, App, Context, Div, Window, prelude::*, px};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::Button,
    menu::{DropdownMenu, PopupMenuItem},
    spinner::Spinner,
};
use gpui_kit_assets::IconName;

fn selected_projects<'a>(
    bot: &'a Bot,
    projects: Option<&'a [Project]>,
    adding: Option<&'a str>,
) -> impl Iterator<Item = (&'a str, &'a str)> {
    let saved = bot.projects.iter().map(|checkout| {
        (
            checkout.project_id.as_str(),
            Some(checkout.folder_name.as_str()),
        )
    });
    let pending = adding
        .filter(|id| !bot.has_project(id))
        .map(|id| (id, None));
    saved.chain(pending).filter_map(move |(id, folder)| {
        let Some(projects) = projects else {
            return folder.map(|name| (id, name));
        };
        let project = projects
            .iter()
            .find(|p| p.id.eq_ignore_ascii_case(id) && p.eligible())?;
        Some((id, project.name.as_str()))
    })
}

impl Editor {
    pub(super) fn load_projects(&mut self, cx: &mut Context<Self>) {
        let client = self.client.clone();
        self.project_list = Some(run(
            cx,
            async move { Project::list(&client).await },
            |editor, result, _| {
                editor.project_list = None;
                match result {
                    Ok(projects) => editor.projects = Some(projects),
                    Err(err) => editor.fail(err),
                }
            },
        ));
    }

    pub(super) fn project_section(&self, bot: &Bot, cx: &Context<Self>) -> Div {
        let mut rows = sheet::card(cx);
        let adding = match &self.operation {
            Some(Operation::ChangingProject { id, adding: true }) => Some(id.as_str()),
            _ => None,
        };
        let mut selected = selected_projects(bot, self.projects.as_deref(), adding).peekable();
        if selected.peek().is_none() {
            rows = rows.child(self.empty_projects(cx));
        }
        for (index, (id, name)) in selected.enumerate() {
            if index > 0 {
                rows = rows.child(sheet::divider(cx));
            }
            rows = rows.child(self.project_row(id, name, cx));
        }
        sheet::section("Projects")
            .child(rows)
            .child(row().w_full().justify_end().child(self.add_menu(bot, cx)))
    }

    fn empty_projects(&self, cx: &App) -> Div {
        let line = row().min_h(px(38.));
        if self.project_list.is_some() {
            return line.child(Spinner::new().small());
        }
        let description = match &self.projects {
            Some(projects) if !projects.iter().any(Project::eligible) => {
                "This machine has no git projects yet."
            }
            _ => "No projects yet.",
        };
        line.child(muted(description, cx))
    }

    fn project_row(&self, id: &str, name: &str, cx: &Context<Self>) -> Div {
        let line = row()
            .min_h(px(38.))
            .gap(px(8.))
            .child(icon(IconName::FolderGit2, 16.).text_color(cx.theme().muted_foreground))
            .child(
                column()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .child(name.to_owned()),
            );
        if matches!(&self.operation, Some(Operation::ChangingProject { id: changing, .. }) if changing.eq_ignore_ascii_case(id))
        {
            return line.child(Spinner::new().small());
        }
        let project = id.to_owned();
        line.child(
            Button::new(format!("remove-{id}"))
                .small()
                .label("Remove")
                .accessibility_label(format!("Remove {name}"))
                .tooltip(format!("Remove {name} from this bot"))
                .disabled(self.operation.is_some())
                .on_click(
                    cx.listener(move |editor, _, _, cx| editor.change_project(&project, false, cx)),
                ),
        )
    }

    fn add_menu(&self, bot: &Bot, cx: &Context<Self>) -> impl gpui::IntoElement {
        let editor = cx.weak_entity();
        let choices: Vec<_> = self
            .projects
            .iter()
            .flatten()
            .filter(|project| project.eligible() && !bot.has_project(&project.id))
            .map(|project| (project.id.clone(), project.name.clone()))
            .collect();
        Button::new("add-project")
            .small()
            .label("Add Project")
            .dropdown_caret(true)
            .disabled(self.operation.is_some() || self.project_list.is_some())
            .dropdown_menu_with_anchor(Anchor::TopRight, move |mut menu, _, _| {
                for (id, name) in &choices {
                    let id = id.clone();
                    let editor = editor.clone();
                    menu = menu.item(PopupMenuItem::new(name.clone()).on_click(move |_, _, cx| {
                        let _ =
                            editor.update(cx, |editor, cx| editor.change_project(&id, true, cx));
                    }));
                }
                let editor = editor.clone();
                menu.scrollable(true).max_h(px(340.)).separator().item(
                    PopupMenuItem::new("New Project…").on_click(move |_, window, cx| {
                        let _ = editor.update(cx, |editor, cx| editor.new_project(window, cx));
                    }),
                )
            })
    }

    fn new_project(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let registered = self
            .projects
            .iter()
            .flatten()
            .flat_map(|p| &p.locations)
            .map(|location| location.folder_path.clone())
            .collect();
        let view = AddProject::open(
            self.client.clone(),
            self.machine_name().to_string(),
            registered,
            window,
            cx,
        );
        cx.subscribe(&view, |editor, _, project: &Project, cx| {
            cx.emit(BotEvent::Changed);
            if !project.eligible() {
                editor.error = Some(format!(
                    "{} isn't a git repository, so a bot can't use it.",
                    project.name
                ));
                cx.notify();
                return;
            }
            let projects = editor.projects.get_or_insert_default();
            if let Some(stale) = projects
                .iter_mut()
                .find(|p| p.id.eq_ignore_ascii_case(&project.id))
            {
                stale.clone_from(project);
            } else {
                projects.push(project.clone());
            }
            editor.change_project(&project.id, true, cx);
        })
        .detach();
    }

    fn change_project(&mut self, id: &str, adding: bool, cx: &mut Context<Self>) {
        let Some(bot) = self.target.edited() else {
            return;
        };
        if self.operation.is_some() || adding == bot.has_project(id) {
            return;
        }
        let bot_id = bot.id.clone();
        let project_id = id.to_owned();
        self.operation = Some(Operation::ChangingProject {
            id: project_id.clone(),
            adding,
        });
        self.error = None;
        let client = self.client.clone();
        run(
            cx,
            async move { projects::change(&client, &bot_id, &project_id, adding).await },
            |editor, result, cx| {
                editor.operation = None;
                match result {
                    Ok(bot) => {
                        editor.target = Target::Edit(bot);
                        cx.emit(BotEvent::Changed);
                    }
                    Err(err) => editor.fail(err),
                }
            },
        )
        .detach();
        cx.notify();
    }
}

#[cfg(test)]
mod tests;
