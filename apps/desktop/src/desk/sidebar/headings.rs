use super::{
    Desk,
    drag::Target,
    groups::{Group, Id},
};
use crate::desk::popup::Menu;
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Project, Workspace},
};
use desktop_projects::{ProjectPreferences, Selection};
use desktop_ui::{icon, row};
use gpui::{
    AccessibleAction, AnyElement, App, Context, Div, MouseButton, Role, Stateful, Window, div,
    prelude::*, px,
};
use gpui_component::{
    ActiveTheme,
    menu::{ContextMenuExt, PopupMenu},
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;
use std::rc::Rc;

const HEADER: &str = "sidebar-group";
const ICON_SLOT: f32 = 18.;

impl Desk {
    pub(super) fn group_header(&self, group: &Group<'_>, cx: &Context<Self>) -> AnyElement {
        let (title, glyph) = match &group.id {
            Id::Project(_) => (group.title.as_str(), IconName::Folder),
            Id::Machine(id) if *id == self.machine.id => (group.title.as_str(), IconName::Monitor),
            Id::Machine(id) => self
                .peers
                .iter()
                .find(|peer| peer.machine.id == *id)
                .map_or(("Unknown Machine", IconName::CircleQuestionMark), |peer| {
                    (peer.machine.name.as_str(), IconName::Monitor)
                }),
            _ => return div().into_any_element(),
        };
        let id = group.id.clone();
        let menu = Menu::new(cx);
        let header = row()
            .id(format!("group-{}", id.key()))
            .group(HEADER)
            .tab_group()
            .w_full()
            .h(px(28.))
            .flex_none()
            .mt(px(1.))
            .px(px(10.))
            .gap(px(6.))
            .rounded(px(9.))
            .hover(|s| s.bg(cx.theme().foreground.opacity(0.06)))
            .child(disclosure(group, title, glyph, cx))
            .when_some(self.group_chat(group, cx), |header, chat| {
                header.child(chat.button(id.clone(), title, cx))
            });

        self.draggable(header, Target::Header(id.clone()), title.to_owned(), cx)
            .context_menu(move |menu_view, _, cx| menu.heading(&id, menu_view, cx))
            .into_any_element()
    }

    fn current_group(&self, id: &Id, cx: &App) -> Option<Group<'_>> {
        if !self.visible || self.bots.is_some() || self.modal_open() || cx.has_active_drag() {
            return None;
        }
        self.listing()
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
        if closed {
            self.state.collapsed.insert(id.key());
        } else {
            self.state.collapsed.remove(&id.key());
        }
        self.save(cx);
        cx.notify();
    }

    fn group_chat(&self, group: &Group<'_>, cx: &App) -> Option<NewChatTarget> {
        if self.loading || self.offline.is_some() {
            return None;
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
        if let Some(project) = &chat.project
            && chat.machine == self.machine.id
        {
            if let Err(message) = self.new_project_chat(&project.id, w, cx) {
                self.notice = Some(message.into());
                cx.notify();
            }
            return;
        }
        self.get_started(w, cx);
        self.home.update(cx, |home, cx| match chat.project {
            Some(project) => home.choose_project(&chat.machine, project, cx),
            None => home.choose_machine(chat.machine, cx),
        });
    }
}

fn disclosure(
    group: &Group<'_>,
    title: &str,
    glyph: IconName,
    cx: &Context<Desk>,
) -> Stateful<Div> {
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
        .tab_index(0)
        .focus_visible(|s| s.text_color(cx.theme().primary))
        .cursor_pointer()
        .flex_1()
        .min_w_0()
        .h_full()
        .gap(px(7.))
        .text_color(cx.theme().foreground)
        .on_click(cx.listener(move |desk, _, _, cx| desk.set_group_closed(&id, !closed, cx)))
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

fn heading_icon(glyph: IconName, closed: bool, cx: &App) -> Div {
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
        .text_color(cx.theme().muted_foreground)
        .child(
            div()
                .group_hover(HEADER, |s| s.invisible())
                .child(icon(glyph, 13.)),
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
    fn heading(&self, id: &Id, menu: PopupMenu, cx: &mut Context<PopupMenu>) -> PopupMenu {
        let Some(owner) = self.0.upgrade() else {
            return menu;
        };
        self.cover_browser(cx);
        let desk = owner.read(cx);
        let Some(group) = desk.current_group(id, cx) else {
            return menu;
        };
        let closed = group.closed;
        let (label, glyph) = disclosure_action(closed);
        let toggle = id.clone();
        let menu = menu.item(
            self.item(label, move |desk, _, cx| {
                desk.set_group_closed(&toggle, !closed, cx)
            })
            .icon(glyph),
        );
        let Some(chat) = desk.group_chat(&group, cx) else {
            return menu;
        };
        let id = group.id;
        menu.separator().item(
            self.item("New Chat", move |desk, w, cx| {
                desk.open_group_chat(&id, &chat, w, cx)
            })
            .icon(IconName::SquarePen),
        )
    }
}

struct NewChatTarget {
    connection: ConnectionId,
    machine: String,
    project: Option<Selection>,
}

impl NewChatTarget {
    fn resolve<'a>(
        group: &Group<'_>,
        preferred: &str,
        choices: &ProjectPreferences,
        route: impl FnOnce(&str) -> Option<(ConnectionId, &'a Navigation)>,
    ) -> Option<Self> {
        let first = *group.roots.first()?;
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
            let project = member(nav, root, key)?;
            Some(Selection {
                id: project.id.clone(),
                name: project.name.clone(),
                new_worktree: choices.saved_worktree(
                    machine,
                    &project.id,
                    project.default_run_location.as_deref(),
                ),
            })
        } else {
            None
        };
        Some(Self {
            connection,
            machine: machine.clone(),
            project,
        })
    }

    fn revalidate(&self, current: Option<Self>) -> Option<Self> {
        current.filter(|next| {
            self.connection == next.connection
                && self.machine == next.machine
                && self.project.as_ref().map(|p| &p.id) == next.project.as_ref().map(|p| &p.id)
        })
    }

    fn button(self, id: Id, title: &str, cx: &Context<Desk>) -> Stateful<Div> {
        let label = format!("New chat in {title}");
        let open = Rc::new(cx.listener(move |desk, _: &(), w, cx| {
            desk.open_group_chat(&id, &self, w, cx);
        }));
        let accessible = open.clone();
        row()
            .id("new-chat")
            .role(Role::Button)
            .aria_label(label.clone())
            .tooltip(move |w, cx| Tooltip::new(label.clone()).build(w, cx))
            .tab_index(0)
            .cursor_pointer()
            .flex_none()
            .h(px(ICON_SLOT))
            .w_0()
            .overflow_hidden()
            .justify_center()
            .text_color(cx.theme().muted_foreground)
            .group_hover(HEADER, |s| s.w(px(ICON_SLOT)))
            .focus_visible(|s| s.w(px(ICON_SLOT)).text_color(cx.theme().primary))
            .hover(|s| s.text_color(cx.theme().foreground))
            .on_a11y_action(AccessibleAction::Click, move |_, w, cx| {
                accessible(&(), w, cx)
            })
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_click(move |_, w, cx| {
                cx.stop_propagation();
                open(&(), w, cx);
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
    if matches.next().is_some()
        || project.is_bot
        || project.is_scratch
        || project.id.trim().is_empty()
    {
        return None;
    }
    if let Some(repo) = key.strip_prefix("repo|")
        && project.repo_key.as_deref() != Some(repo)
    {
        return None;
    }
    project
        .locations
        .iter()
        .any(|location| {
            location.server_id == root.server_id && !location.folder_path.trim().is_empty()
        })
        .then_some(project)
}

#[cfg(test)]
mod tests;
