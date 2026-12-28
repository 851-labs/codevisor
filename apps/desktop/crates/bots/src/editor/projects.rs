mod sources;

use super::review::{Confirmed, Review};
use super::{Editor, Operation, Target};
use crate::{
    BotEvent,
    conversation::Bot,
    projects::{self, AddProject, Choice, CloneRepository, Project, Registered, Transfer},
    sheet,
};
use desktop_ui::{Spinner, column, icon, muted, row, run};
use gpui::{Anchor, App, Context, Div, Window, prelude::*, px};
use gpui_component::{
    ActiveTheme, Disableable, Sizable, WindowExt,
    button::Button,
    menu::{DropdownMenu, PopupMenuItem},
    notification::Notification,
};
use gpui_kit_assets::IconName;
pub(super) use sources::Peer;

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
    pub(super) fn review_access(
        &mut self,
        target: super::Route,
        access: desktop_projects::RepositoryAccess,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let sheet = match CloneRepository::authorize(target.clone(), access, window, cx) {
            Ok(sheet) => sheet,
            Err(error) => return self.fail(error),
        };
        cx.subscribe_in(
            &sheet,
            window,
            move |editor, _, _: &projects::AccessGranted, window, cx| {
                if target.check().is_ok()
                    && editor
                        .destination
                        .as_ref()
                        .is_some_and(|d| d.id == target.id())
                    && editor
                        .peer_client()
                        .is_some_and(|c| c.connection_id() == target.client().connection_id())
                {
                    sheet::Sheet::submit(editor, window, cx);
                }
            },
        )
        .detach();
    }

    pub(super) fn load_projects(&mut self, cx: &mut Context<Self>) {
        let Some(route) = self.machine.clone() else {
            return;
        };
        self.project_list = Some(run(
            cx,
            async move { Project::list(&route).await },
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
                rows = rows.child(sheet::field_divider(cx));
            }
            rows = rows.child(self.project_row(id, name, cx));
        }
        sheet::section("Projects")
            .child(rows)
            .child(row().w_full().justify_end().child(self.add_menu(cx)))
    }

    fn empty_projects(&self, cx: &App) -> Div {
        let line = row().min_h(px(38.));
        if self.setup.is_some() || self.project_list.is_some() {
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
                .disabled(self.operation.is_some() || self.projects.is_none())
                .on_click(cx.listener(move |editor, _, window, cx| {
                    if let Some(project) = editor
                        .projects
                        .iter()
                        .flatten()
                        .find(|p| p.id.eq_ignore_ascii_case(&project))
                        .cloned()
                    {
                        editor.review_project(project, false, window, cx);
                    }
                })),
        )
    }

    fn add_menu(&self, cx: &Context<Self>) -> impl gpui::IntoElement {
        let editor = cx.weak_entity();
        Button::new("add-project")
            .small()
            .label("Add Project")
            .dropdown_caret(true)
            .disabled(self.operation.is_some() || self.projects.is_none())
            .dropdown_menu_with_anchor(Anchor::TopRight, move |mut menu, _, cx| {
                let Some(view) = editor.upgrade() else {
                    return menu;
                };
                let view = view.read(cx);
                for choice in view.available_projects() {
                    let editor = editor.clone();
                    let name = &choice.project.name;
                    let mut label = name.clone();
                    let mut enabled = true;
                    if let Some(source) = choice.source.as_deref().and_then(|id| view.source(id)) {
                        let setup = choice.project.setup_label();
                        enabled = setup.is_some();
                        let action = setup.unwrap_or("No shareable Git remote");
                        label = format!("{name} · {} · {action}", source.name());
                    }
                    menu = menu.item(PopupMenuItem::new(label).disabled(!enabled).on_click(
                        move |_, window, cx| {
                            let _ = editor.update(cx, |editor, cx| {
                                editor.pick_project(choice.clone(), window, cx)
                            });
                        },
                    ));
                }
                if view.peers.iter().any(|p| p.loading.is_some()) {
                    menu = menu.label("Loading projects from other machines…");
                }
                for peer in view
                    .peers
                    .iter()
                    .filter(|p| p.projects.is_none() && p.loading.is_none())
                {
                    let editor = editor.clone();
                    let id = peer.route.id().to_owned();
                    let label = format!("Retry loading projects from {}", peer.route.name());
                    menu = menu.item(PopupMenuItem::new(label).on_click(move |_, _, cx| {
                        let _ = editor.update(cx, |editor, cx| {
                            if let Some(peer) = editor.peers.iter_mut().find(|p| p.route.id() == id)
                            {
                                *peer = Peer::load(peer.route.clone(), cx);
                                cx.notify();
                            }
                        });
                    }));
                }
                let editor = editor.clone();
                menu.scrollable(true).max_h(px(340.)).separator().item(
                    PopupMenuItem::new("New Project…")
                        .disabled(view.fleet_loading.is_some())
                        .on_click(move |_, window, cx| {
                            let _ = editor.update(cx, |editor, cx| editor.new_project(window, cx));
                        }),
                )
            })
    }

    fn pick_project(&mut self, choice: Choice, window: &mut Window, cx: &mut Context<Self>) {
        let Some(source) = choice.source else {
            return self.review_project(choice.project, true, window, cx);
        };
        let (Some(route), Some(target)) = (self.source(&source), self.machine.clone()) else {
            return;
        };
        if self.operation.is_some() || choice.project.setup_label().is_none() {
            return;
        }
        if let Err(error) = route.check_transfer_to(&target) {
            self.fail(error);
            cx.notify();
            return;
        }
        let transfer = Transfer {
            source: route.clone(),
            project: choice.project,
        };
        let sheet = CloneRepository::open(target, Some(transfer), window, cx);
        cx.subscribe(&sheet, |editor, _, _: &gpui::DismissEvent, cx| {
            editor.load_peer_projects(cx);
            cx.notify();
        })
        .detach();
        cx.subscribe_in(
            &sheet,
            window,
            |editor, _, project: &Project, window, cx| {
                editor.local_project(project, window, cx);
            },
        )
        .detach();
    }

    fn new_project(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(home) = self.machine.clone() else {
            return;
        };
        if self.operation.is_some() {
            return;
        }
        let view = AddProject::open(home, self.connected_peers(), window, cx);
        cx.subscribe_in(
            &view,
            window,
            |editor, _, added: &Registered, window, cx| {
                if editor
                    .machine
                    .as_ref()
                    .is_some_and(|m| m.id() == added.machine)
                {
                    editor.local_project(&added.project, window, cx);
                } else if let Some(peer) = editor
                    .peers
                    .iter_mut()
                    .find(|p| p.route.id() == added.machine)
                {
                    if peer.projects.is_none() {
                        *peer = Peer::load(peer.route.clone(), cx);
                    } else {
                        sources::record(&mut peer.projects, &added.project);
                    }
                    window.push_notification(
                        Notification::success(format!(
                            "Registered {} on {}. The bot’s projects are unchanged.",
                            added.project.name,
                            peer.route.name()
                        )),
                        cx,
                    );
                    cx.notify();
                }
            },
        )
        .detach();
    }

    fn local_project(&mut self, project: &Project, window: &mut Window, cx: &mut Context<Self>) {
        cx.emit(BotEvent::Changed(self.client.connection_id()));
        sources::record(&mut self.projects, project);
        if project.eligible() {
            self.review_project(project.clone(), true, window, cx);
        } else {
            self.error = Some(format!(
                "{} isn't a git repository, so a bot can't use it.",
                project.name
            ));
        }
        cx.notify();
    }

    fn review_project(
        &self,
        project: Project,
        adding: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(bot) = self.target.edited() else {
            return;
        };
        if self.operation.is_some() || adding == bot.has_project(&project.id) {
            return;
        }
        let sheet =
            Review::project(&bot.name, self.machine_name(), &project, adding).open(window, cx);
        cx.subscribe(&sheet, move |editor, _, _: &Confirmed, cx| {
            editor.change_project(project.clone(), adding, cx);
        })
        .detach();
    }

    fn change_project(&mut self, project: Project, adding: bool, cx: &mut Context<Self>) {
        let (Some(bot), Some(route)) = (self.target.edited().cloned(), self.machine.clone()) else {
            return;
        };
        if self.operation.is_some() || adding == bot.has_project(&project.id) {
            return;
        }
        self.operation = Some(Operation::ChangingProject {
            id: project.id.clone(),
            adding,
        });
        self.error = None;
        run(
            cx,
            async move { projects::change(&route, &bot, &project, adding).await },
            |editor, result, cx| {
                editor.operation = None;
                match result {
                    Ok(bot) => {
                        editor.target = Target::Edit(bot);
                        cx.emit(BotEvent::Changed(editor.client.connection_id()));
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
