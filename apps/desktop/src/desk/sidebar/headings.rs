use super::{
    Desk,
    drag::Target,
    groups::{Group, Id},
    keyboard::{Controls, SidebarButton},
    rows::LEADING,
};
use crate::desk::{
    fleet::{PeerAction, PeerTarget},
    popup::Menu,
};
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Project, Workspace},
};
use desktop_icons::{Symbol, sandbox_vendor};
use desktop_projects::{ProjectPreferences, Selection};
use desktop_ui::{icon, row};
use gpui::{
    AnyElement, App, Context, Div, MouseButton, Role, Stateful, Window, div, prelude::*, px,
};
use gpui_component::{ActiveTheme, menu::PopupMenuItem, tooltip::Tooltip};
use gpui_kit_assets::IconName;

const HEADER: &str = "sidebar-group";
const ICON_SLOT: f32 = 18.;

impl Desk {
    pub(super) fn group_header(
        &self,
        group: &Group<'_>,
        keys: &mut Controls,
        cx: &Context<Self>,
    ) -> AnyElement {
        let (title, glyph) = match &group.id {
            Id::Project(_) => (group.title.as_str(), Symbol::Named(IconName::Folder)),
            Id::SandboxProfile(_) => (
                group.title.as_str(),
                sandbox_vendor(group.sandbox.map_or("", |profile| &profile.provider)),
            ),
            Id::Machine(id) => {
                let symbol = if let Some(saved) = group.saved.first() {
                    let owner = saved.offer.owner();
                    (owner.server == *id).then(|| self.sidebar_symbols.symbol(owner, None))
                } else {
                    self.sidebar_desks(cx)
                        .find(|desk| desk.machine.id == *id)
                        .map(Desk::machine_symbol)
                };
                match symbol {
                    Some(symbol) => (group.title.as_str(), symbol),
                    None => (
                        "Unknown Machine",
                        Symbol::System("questionmark.circle", IconName::CircleQuestionMark),
                    ),
                }
            }
            _ => return div().into_any_element(),
        };
        let id = group.id.clone();
        let menu = Menu::new(cx);
        let header = row()
            .id(format!("group-{}", id.key()))
            .group(HEADER)
            .w_full()
            .h(px(26.))
            .pt(px(1.))
            .flex_none()
            .mt(px(1.))
            .px(px(10.))
            .gap(px(6.))
            .rounded(px(9.))
            .hover(|s| s.bg(cx.theme().foreground.opacity(0.06)))
            .child(keys.primary(disclosure(group, title, glyph, cx), cx))
            .when_some(self.group_chat(group, cx), |header, chat| {
                let button = chat
                    .button(id.clone(), title, cx)
                    .when(keys.show_action(), |b| b.w(px(ICON_SLOT)));
                header.child(keys.action(button, cx))
            });

        if group.roots.is_empty() && !group.saved.is_empty() {
            return header.into_any_element();
        }
        let header = self.draggable(header, Target::Header(id.clone()), title.to_owned(), cx);
        menu.attach(header, super::menu::Subject::Heading(id))
            .into_any_element()
    }

    fn current_group<'a>(&'a self, id: &Id, cx: &'a App) -> Option<Group<'a>> {
        if !self.visible || self.bots.is_some() || self.modal_open() || cx.has_active_drag() {
            return None;
        }
        self.listing(cx)
            .groups
            .into_iter()
            .find(|group| group.id == *id)
    }

    fn set_group_closed(&mut self, id: &Id, closed: bool, cx: &mut Context<Self>) {
        if self
            .current_group(id, cx)
            .is_none_or(|group| group.closed == closed)
        {
            return;
        }
        self.edit_sidebar(cx, |state| {
            state.collapsed.remove(&id.order_key());
            if closed {
                state.collapsed.insert(id.key());
            } else {
                state.collapsed.remove(&id.key());
            }
        });
    }

    fn group_chat(&self, group: &Group<'_>, cx: &App) -> Option<NewChatTarget> {
        if self.loading || self.offline.is_some() {
            return None;
        }
        if let Id::SandboxProfile(id) = &group.id {
            let profile = group.sandbox.filter(|profile| &profile.profile_id == id)?;
            let connection = profile.owner?;
            let owner = self.sidebar_desk(connection, cx)?;
            if !owner.sandbox_owner(profile) {
                return None;
            }
            return Some(NewChatTarget {
                connection,
                machine: owner.machine.id.clone(),
                project: None,
                sandbox: Some(Box::new(profile.clone())),
            });
        }
        let preferred = self
            .home
            .read(cx)
            .connection()
            .and_then(|connection| self.machine_for(connection))
            .unwrap_or(&self.machine);
        let choices = &self.profile.read(cx).preferences.project_choices;
        NewChatTarget::resolve(group, &preferred.id, choices, |machine| {
            self.group_route(machine, cx)
        })
    }

    fn group_route<'a>(
        &'a self,
        machine: &str,
        cx: &'a App,
    ) -> Option<(ConnectionId, &'a Navigation)> {
        let client = self
            .routes
            .resource_client(&self.machine.id, &self.client, Some(machine))?;
        let connection = client.connection_id();
        if machine == self.machine.id {
            if client.is_relayed() && !self.routes.approved(machine, &client) {
                return None;
            }
            return Some((connection, &self.nav));
        }
        let owner = self.peer(connection)?.read(cx);
        if owner.loading
            || owner.offline.is_some()
            || owner.machine.id != machine
            || owner.client.connection_id() != connection
        {
            return None;
        }
        Some((connection, &owner.nav))
    }

    fn open_group_chat(
        &mut self,
        id: &Id,
        expected: &NewChatTarget,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(group) = self.current_group(id, cx) else {
            return;
        };
        let Some(chat) = expected.revalidate(self.group_chat(&group, cx)) else {
            return;
        };
        let connection = chat.connection;
        if let Some(group) = chat.sandbox {
            if connection == self.client.connection_id() {
                self.open_sandbox_chat(&group, w, cx);
            } else {
                self.send_to_peer(
                    PeerTarget {
                        connection,
                        action: PeerAction::SandboxChat(group),
                    },
                    cx,
                );
            }
            return;
        }
        if let Some(peer) = self.peer(connection)
            && peer.read(cx).client.is_runner()
        {
            let Some(project) = peer.read(cx).runner_project() else {
                return;
            };
            if chat
                .project
                .as_ref()
                .is_none_or(|selected| selected.id == project)
            {
                self.send_to_peer(
                    PeerTarget {
                        connection,
                        action: PeerAction::RunnerChat(project.to_owned()),
                    },
                    cx,
                );
            }
            return;
        }
        if let Some(project) = &chat.project
            && chat.machine == self.machine.id
            && self.client.is_runner()
        {
            if let Err(message) = self.new_project_chat(&project.id, w, cx) {
                self.notice = Some(message.into());
                cx.notify();
            }
            return;
        }
        self.get_started(w, cx);
        self.home.update(cx, |home, cx| match chat.project {
            Some(project) => {
                if home.choose_project(&chat.machine, connection, project.clone(), None, cx) {
                    cx.global_mut::<ProjectPreferences>()
                        .remember_project(&chat.machine, project);
                }
            }
            None => home.choose_machine(chat.machine, cx),
        });
    }
}

fn disclosure(group: &Group<'_>, title: &str, glyph: Symbol, cx: &Context<Desk>) -> Stateful<Div> {
    let closed = group.closed;
    let id = group.id.clone();
    let (action, _) = disclosure_action(closed);
    row()
        .id("disclosure")
        .role(Role::Button)
        .aria_label(title.to_owned())
        .aria_description(format!("{action} {title}"))
        .aria_expanded(!closed)
        .aria_value(if closed { "Collapsed" } else { "Expanded" })
        .rounded(px(6.))
        .cursor_pointer()
        .flex_1()
        .min_w_0()
        .h_full()
        .gap(px(7.))
        .text_color(desktop_ui::material::label(cx))
        .on_sidebar_action(cx, move |desk, _, _, cx| {
            desk.set_group_closed(&id, !closed, cx)
        })
        .child(heading_icon(glyph, closed, cx))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .truncate()
                .text_ellipsis_middle()
                .child(title.to_owned()),
        )
}

fn heading_icon(glyph: Symbol, closed: bool, cx: &App) -> Div {
    let arrow = if closed {
        IconName::ChevronRight
    } else {
        IconName::ChevronDown
    };
    row()
        .relative()
        .size(px(ICON_SLOT))
        .flex_none()
        .justify_center()
        .text_color(crate::appearance::sidebar_detail(cx, false))
        .child(
            div()
                .group_hover(HEADER, |s| s.invisible())
                .child(LEADING.render(glyph)),
        )
        .child(
            row()
                .absolute()
                .inset_0()
                .justify_center()
                .invisible()
                .group_hover(HEADER, |s| s.visible())
                .child(icon(arrow, 11.)),
        )
}

fn disclosure_action(closed: bool) -> (&'static str, IconName) {
    if closed {
        ("Expand", IconName::UnfoldVertical)
    } else {
        ("Collapse", IconName::FoldVertical)
    }
}

impl Menu {
    pub(super) fn heading_items(&self, id: &Id, cx: &App) -> Vec<(&'static str, PopupMenuItem)> {
        let Some(owner) = self.0.upgrade() else {
            return vec![];
        };
        let desk = owner.read(cx);
        let Some(group) = desk.current_group(id, cx) else {
            return vec![];
        };
        let closed = group.closed;
        let (label, glyph) = disclosure_action(closed);
        let toggle = id.clone();
        let symbol = if closed { "chevron.down" } else { "chevron.up" };
        let mut items = vec![(
            symbol,
            self.item(label, move |desk, _, cx| {
                desk.set_group_closed(&toggle, !closed, cx)
            })
            .icon(glyph),
        )];
        if let Some(chat) = desk.group_chat(&group, cx) {
            let id = group.id;
            items.push(("", PopupMenuItem::separator()));
            items.push((
                "square.and.pencil",
                self.item("New Chat", move |desk, w, cx| {
                    desk.open_group_chat(&id, &chat, w, cx)
                })
                .icon(IconName::SquarePen),
            ));
        }
        items
    }
}

struct NewChatTarget {
    connection: ConnectionId,
    machine: String,
    project: Option<Selection>,
    sandbox: Option<Box<desktop_machines::SandboxGroup>>,
}

impl NewChatTarget {
    fn resolve<'a>(
        group: &Group<'_>,
        preferred: &str,
        choices: &ProjectPreferences,
        route: impl Fn(&str) -> Option<(ConnectionId, &'a Navigation)>,
    ) -> Option<Self> {
        let first = *group.roots.first()?;
        if let Id::Project(key) = &group.id
            && let Some(repo) = key.strip_prefix("repo|")
            && !preferred.trim().is_empty()
            && !group.roots.iter().any(|ws| ws.server_id == preferred)
            && let Some((connection, nav)) = route(preferred)
            && let Some(project) = nav
                .projects
                .iter()
                .filter(|p| super::groups::repo(p) == Some(repo) && usable(p, preferred))
                .min_by_key(|p| (&p.created_at, &p.id))
            && nav
                .projects
                .iter()
                .filter(|p| p.id.eq_ignore_ascii_case(&project.id))
                .count()
                == 1
        {
            return Some(Self::for_member(
                connection,
                preferred,
                Some(project),
                choices,
            ));
        }
        let root = match &group.id {
            Id::Machine(id) if first.server_id == *id => first,
            Id::Project(_) => group
                .roots
                .iter()
                .copied()
                .find(|ws| ws.server_id == preferred)
                .unwrap_or(first),
            _ => return None,
        };
        let machine = &root.server_id;
        if machine.trim().is_empty() {
            return None;
        }
        let (connection, nav) = route(machine)?;
        let project = if let Id::Project(key) = &group.id {
            Some(member(nav, root, key)?)
        } else {
            None
        };
        Some(Self::for_member(connection, machine, project, choices))
    }

    fn for_member(
        connection: ConnectionId,
        machine: &str,
        project: Option<&Project>,
        choices: &ProjectPreferences,
    ) -> Self {
        Self {
            connection,
            machine: machine.into(),
            sandbox: None,
            project: project.map(|project| Selection {
                id: project.id.clone(),
                name: project.name.clone(),
                new_worktree: choices.saved_worktree(
                    machine,
                    &project.id,
                    project.default_run_location.as_deref(),
                ),
            }),
        }
    }

    fn revalidate(&self, current: Option<Self>) -> Option<Self> {
        current.filter(|next| {
            self.connection == next.connection
                && self.machine == next.machine
                && self.sandbox == next.sandbox
                && self.project.as_ref().map(|p| &p.id) == next.project.as_ref().map(|p| &p.id)
        })
    }

    fn button(self, id: Id, title: &str, cx: &Context<Desk>) -> Stateful<Div> {
        let label = format!("New chat in {title}");
        row()
            .id("new-chat")
            .role(Role::Button)
            .aria_label(label.clone())
            .tooltip(move |w, cx| Tooltip::new(label.clone()).build(w, cx))
            .rounded(px(5.))
            .cursor_pointer()
            .flex_none()
            .h(px(ICON_SLOT))
            .w_0()
            .overflow_hidden()
            .justify_center()
            .text_color(crate::appearance::sidebar_detail(cx, false))
            .group_hover(HEADER, |s| s.w(px(ICON_SLOT)))
            .hover(|s| s.text_color(cx.theme().foreground))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_sidebar_action(cx, move |desk, _, w, cx| {
                cx.stop_propagation();
                desk.open_group_chat(&id, &self, w, cx);
            })
            .child(icon(IconName::SquarePen, 13.))
    }
}

fn member<'a>(nav: &'a Navigation, root: &Workspace, key: &str) -> Option<&'a Project> {
    let mut matches = nav
        .projects
        .iter()
        .filter(|p| p.id.eq_ignore_ascii_case(&root.project_id));
    let project = matches.next()?;
    (matches.next().is_none()
        && usable(project, &root.server_id)
        && key
            .strip_prefix("repo|")
            .is_none_or(|repo| project.repo_key.as_deref() == Some(repo)))
    .then_some(project)
}

fn usable(project: &Project, machine: &str) -> bool {
    !project.is_bot
        && !project.is_scratch
        && !project.id.trim().is_empty()
        && project.locations.iter().any(|location| {
            location.server_id == machine && !location.folder_path.trim().is_empty()
        })
}

#[cfg(test)]
mod tests;
