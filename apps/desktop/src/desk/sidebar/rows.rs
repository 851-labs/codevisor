use super::keyboard::{Controls, Frame, Key, SidebarButton};
use super::{Action, Desk, Id, Menu, Row, Target, git, groups, tabs::SidebarTab};
use crate::{
    appearance,
    controls::tool,
    desk::pending::PendingRow,
    profile::{RowDetail, ServerState},
};
use desktop_core::navigation::Workspace;
use desktop_ui::{column, icon, muted, row};
use gpui::{
    Animation, AnimationExt, App, Context, Div, FontWeight, MouseButton, Role, Stateful, div,
    prelude::*, px,
};
use gpui_component::{ActiveTheme, menu::ContextMenuExt, tooltip::Tooltip};
use gpui_kit_assets::IconName;
use std::time::Duration;

fn sidebar_row(
    id: String,
    title: &str,
    subtitle: String,
    selected: bool,
    mark: impl IntoElement,
    cx: &App,
) -> Stateful<Div> {
    let hover = cx.theme().foreground.opacity(0.06);
    row()
        .id(id)
        .role(Role::Button)
        .aria_label(title.to_owned())
        .px(px(10.))
        .gap(px(7.))
        .flex_none()
        .h(px(if subtitle.is_empty() { 28. } else { 41. }))
        .rounded(px(9.))
        .cursor_pointer()
        .when(selected, |d| d.bg(appearance::selected(cx)))
        .when(!selected, |d| d.hover(move |d| d.bg(hover)))
        .child(row().flex_none().w(px(18.)).justify_center().child(mark))
        .child(
            column()
                .flex_1()
                .min_w_0()
                .gap(px(1.))
                .child(
                    div()
                        .w_full()
                        .truncate()
                        .line_height(px(16.))
                        .font_weight(FontWeight::MEDIUM)
                        .child(title.to_owned()),
                )
                .when(!subtitle.is_empty(), |d| {
                    d.child(
                        muted(subtitle, cx)
                            .text_size(px(11.))
                            .line_height(px(13.))
                            .truncate(),
                    )
                }),
        )
}

fn pending_row(
    pending: &PendingRow,
    group: &Id,
    settings: &ServerState,
    machine: Option<&Desk>,
    keys: &mut Controls,
    cx: &Context<Desk>,
) -> Stateful<Div> {
    let (owner, id) = (pending.owner, pending.id);
    let mut subtitle = pending.status.to_owned();
    if !matches!(group, Id::Project(_))
        && settings.row_details.contains(&RowDetail::Project)
        && let Some(name) = pending
            .project_name
            .as_deref()
            .filter(|name| !name.is_empty())
    {
        subtitle.push_str(" · ");
        subtitle.push_str(name);
    }
    let mark = if pending.busy {
        starting(cx)
    } else {
        icon(IconName::RefreshCw, 15.)
            .text_color(cx.theme().primary)
            .into_any_element()
    };
    sidebar_row(
        format!("pending-{owner:?}-{id}"),
        &pending.title,
        subtitle,
        pending.selected,
        mark,
        cx,
    )
    .group("pending-draft")
    .map(|line| keys.primary(line, cx))
    .aria_description(pending.status)
    .on_sidebar_action(cx, move |desk, _, w, cx| {
        desk.open_pending(owner, id, w, cx)
    })
    .when_some(machine, |line, desk| {
        line.child(desk.machine_detail(id, cx))
    })
    .when(!pending.busy, |line| {
        line.child(
            row()
                .id("discard")
                .role(Role::Button)
                .aria_label(format!("Discard draft {}", pending.title))
                .cursor_pointer()
                .flex_none()
                .size(px(22.))
                .justify_center()
                .rounded(px(6.))
                .opacity(if pending.selected { 1. } else { 0. })
                .map(|button| keys.action(button, cx))
                .group_hover("pending-draft", |d| d.opacity(1.))
                .tooltip(|w, cx| Tooltip::new("Discard draft…").build(w, cx))
                .text_color(cx.theme().muted_foreground)
                .hover(|d| {
                    d.bg(cx.theme().danger.opacity(0.09))
                        .text_color(cx.theme().danger)
                })
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_sidebar_action(cx, move |desk, _, w, cx| {
                    cx.stop_propagation();
                    desk.discard_pending(owner, id, w, cx);
                })
                .child(icon(IconName::X, 14.)),
        )
    })
}

fn starting(cx: &App) -> gpui::AnyElement {
    const FRAMES: [&str; 10] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
    let glyph = row()
        .size(px(14.))
        .justify_center()
        .font_family(cx.theme().mono_font_family.clone())
        .text_color(cx.theme().muted_foreground)
        .text_size(px(14.))
        .line_height(px(14.));
    if cx.reduce_motion() {
        return glyph.child(FRAMES[0]).into_any_element();
    }
    let cycle = Duration::from_millis(125 * FRAMES.len() as u64);
    let animation = Animation::new(cycle)
        .repeat_synced()
        .with_steps(FRAMES.len());
    glyph
        .with_animation("starting", animation, |frame, phase| {
            let index = (phase * FRAMES.len() as f32).round() as usize % FRAMES.len();
            frame.child(FRAMES[index])
        })
        .into_any_element()
}

impl Desk {
    pub(super) fn groups(
        &self,
        new_chat_index: usize,
        frame: &mut Frame<'_>,
        cx: &Context<Self>,
    ) -> Vec<gpui::AnyElement> {
        let mut elements = Vec::new();
        let listing = self.listing(cx);
        let indices = self.sidebar_indices(cx);
        let state = &self.sidebar_host(cx).state;
        let mut git_rows = self.git_rows(state);
        let offset = new_chat_index + 1;
        let mut target_index = listing.new_chat_selected.then_some(new_chat_index);
        for group in &listing.groups {
            let closed = group.closed;
            let show_machine =
                state.row_details.contains(&RowDetail::Machine) && !listing.names_machine(group);
            let enter = elements.is_empty() && listing.new_chat_selected;
            let keys = frame.row(Key::Header(group.id.clone()), enter, cx);
            elements.push(self.section_header(group, keys, cx));
            for (row_index, item) in listing.visible_rows(group).enumerate() {
                let focused = item.selected;
                let depth = item.depth;
                let indent = depth.min(6) as f32 * 12. + if group.id.nested() { 8. } else { 0. };
                let position = |line: Stateful<Div>| {
                    line.when(row_index > 0, |row| row.mt(px(1.)))
                        .ml(px(indent))
                };
                let workspace = match item.entry {
                    groups::Entry::CloudArchive(archive) => {
                        let keys = frame.row(Key::CloudArchive(archive.id().to_owned()), false, cx);
                        let subtitle = archive.project().map_or_else(
                            || "Saved in Cloud".to_owned(),
                            |name| format!("{name} · Saved in Cloud"),
                        );
                        let id = format!("cloud-archive-{}", archive.id());
                        let label =
                            format!("View archived workspace {} in Sandboxes", archive.title());
                        let line = sidebar_row(
                            id,
                            archive.title(),
                            subtitle,
                            false,
                            icon(IconName::Cloud, 14.).text_color(cx.theme().muted_foreground),
                            cx,
                        );
                        let target = archive.clone();
                        let line = keys
                            .primary(line, cx)
                            .aria_label(label)
                            .tooltip(|w, cx| Tooltip::new("View in Sandboxes").build(w, cx))
                            .on_sidebar_action(cx, move |desk, _, w, cx| {
                                desk.open_cloud_archive(&target, w, cx)
                            });
                        elements.push(position(line).into_any_element());
                        continue;
                    }
                    groups::Entry::Pending(pending) => {
                        if focused {
                            target_index = Some(offset + elements.len());
                        }
                        let machine = show_machine.then(|| indices[pending.server.as_str()].0);
                        let keys = frame.row(Key::Pending(pending.owner, pending.id), focused, cx);
                        let line = pending_row(pending, &group.id, state, machine, keys, cx);
                        elements.push(position(line).into_any_element());
                        continue;
                    }
                    groups::Entry::Workspace(ws) => ws,
                };
                let (desk, index) = &indices[workspace.server_id.as_str()];
                let connection = desk.client.connection_id();
                let mut tabs = index.tabs(workspace, desk.state.layouts.get(&workspace.id));
                tabs.apply_visibility(closed, focused);
                let selected = tabs.main_selected(focused);
                if selected {
                    target_index = Some(offset + elements.len());
                }
                let target = Row::new(connection, workspace, None);
                let git = git_rows.get(desk, workspace);
                let subtitle = groups::subtitle(
                    state,
                    workspace,
                    tabs.session,
                    tabs.project,
                    matches!(group.id, Id::Project(_)),
                    git.branch.as_deref(),
                );
                let keys = frame.row(
                    Key::Workspace(connection, workspace.id.clone()),
                    selected,
                    cx,
                );
                let line = desk
                    .workspace_row(workspace, selected, &tabs, subtitle, cx)
                    .when_some(git.pull_request, |line, pr| {
                        line.child(git::badge(&target, pr, keys, cx))
                    })
                    .when(show_machine, |line| {
                        line.child(desk.machine_detail(&workspace.id, cx))
                    });
                let line = position(keys.primary(line, cx));
                let line = if workspace.is_archived || depth != 0 || desk.client.is_runner() {
                    line
                } else {
                    self.draggable(
                        line,
                        Target::Workspace(group.id.clone(), target.at.clone()),
                        workspace.name.clone(),
                        cx,
                    )
                };
                let menu = Menu::new(cx);
                elements.push(
                    line.context_menu(move |m, w, cx| menu.workspace(&target, m, w, cx))
                        .into_any_element(),
                );
                for tab in tabs.side {
                    if focused && tab.selected {
                        target_index = Some(offset + elements.len());
                    }
                    let row = Row::new(connection, workspace, Some(tab.pane));
                    let glyph = desk.pane_icon_with(tab.pane, 14., cx, |server, connection, id| {
                        let (owner, index) = indices.get(server)?;
                        if owner.client.connection_id() != connection {
                            return None;
                        }
                        index.session(server, id)
                    });
                    let keys = frame.row(
                        Key::Tab(connection, workspace.id.clone(), tab.pane.id.clone()),
                        focused && tab.selected,
                        cx,
                    );
                    let line = desk
                        .tab_row(&tab, focused, &row, glyph, keys, cx)
                        .ml(px(indent + 8.));
                    let line = if !workspace.is_archived
                        && let Some(layout) = desk.state.layouts.get(&workspace.id)
                        && let Some(tree) = layout.tabs.iter().find(|t| t.contains(&tab.pane.id))
                    {
                        let tab_id = layout.tab_id(tree).to_string();
                        self.draggable(
                            line,
                            Target::Tab(row.at.clone(), tab_id),
                            desk.pane_title(tab.pane).to_owned(),
                            cx,
                        )
                    } else {
                        line
                    };
                    if workspace.is_archived {
                        elements.push(line.into_any_element());
                    } else {
                        let menu = Menu::new(cx);
                        elements.push(
                            line.context_menu(move |m, _, cx| menu.tab(&row, m, cx))
                                .into_any_element(),
                        );
                    }
                }
            }
            if !closed && group.more {
                elements.push(
                    row()
                        .id("more-archived")
                        .role(Role::Button)
                        .aria_label("Show More")
                        .map(|line| frame.row(Key::More, false, cx).primary(line, cx))
                        .h(px(28.))
                        .px_3()
                        .flex_none()
                        .cursor_pointer()
                        .child(muted("Show More", cx))
                        .on_sidebar_action(cx, |desk, _, _, cx| {
                            let Some(archive) = desk.listing(cx).groups.into_iter().find(|group| {
                                group.id == Id::Archive && group.more && !group.closed
                            }) else {
                                return;
                            };
                            desk.sections.limit = archive.roots.len() + groups::PAGE;
                            cx.notify();
                        })
                        .into_any_element(),
                );
            }
        }
        self.sections
            .reveal
            .update(&self.sections.scroll, target_index);
        git_rows.finish(cx);
        elements
    }

    fn workspace_row(
        &self,
        workspace: &Workspace,
        selected: bool,
        tabs: &super::tabs::WorkspaceTabs<'_>,
        subtitle: String,
        cx: &Context<Self>,
    ) -> gpui::Stateful<Div> {
        let target = Row::new(self.client.connection_id(), workspace, tabs.main);
        let id = format!("{}-{}", self.machine.id, workspace.id);
        let archived = workspace.is_archived;
        let state = tabs.session;
        let glyph = match state.map(|s| s.sidebar_state.as_str()) {
            Some("waitingForUser") => IconName::CircleQuestionMark,
            Some("errored") => IconName::TriangleAlert,
            Some("unread") => IconName::CircleDot,
            Some("inProgress") => IconName::LoaderCircle,
            _ if archived => IconName::Archive,
            _ => IconName::MessageSquare,
        };
        let active = state.is_some_and(|s| s.sidebar_state != "idle");
        let mark = if let Some(session) = state.filter(|_| !active && !archived) {
            desktop_icons::harness(&session.harness_id, 16.)
        } else {
            icon(glyph, 16.)
        };
        let mark = mark.text_color(if active {
            cx.theme().primary
        } else {
            cx.theme().muted_foreground
        });
        sidebar_row(
            format!("workspace-{id}"),
            &workspace.name,
            subtitle,
            selected,
            mark,
            cx,
        )
        .on_sidebar_action(cx, move |this, _, window, cx| {
            target.perform(Action::Select { keep: false }, this, window, cx);
        })
    }

    fn machine_detail(&self, id: impl std::fmt::Display, cx: &App) -> Stateful<Div> {
        let name = self.machine.name.clone();
        div()
            .id(format!("machine-{}-{id}", self.machine.id))
            .role(Role::Label)
            .aria_label(format!("On {name}"))
            .tooltip(move |w, cx| Tooltip::new(name.clone()).build(w, cx))
            .child(icon(IconName::HardDrive, 14.).text_color(cx.theme().muted_foreground))
    }

    fn tab_row(
        &self,
        tab: &SidebarTab<'_>,
        focused: bool,
        target: &Row,
        glyph: gpui::AnyElement,
        keys: &mut Controls,
        cx: &Context<Self>,
    ) -> gpui::Stateful<Div> {
        let pane = tab.pane;
        let title = self.pane_title(pane).to_owned();
        let id = format!("{}-{}", self.machine.id, pane.id);
        let open = target.clone();
        let close = target.clone();
        let preview = self
            .state
            .preview(&pane.workspace_id)
            .is_some_and(|p| p.pane == pane.id);
        let selected = focused && tab.selected;
        let hover = cx.theme().foreground.opacity(0.06);
        row()
            .id(format!("tab-{id}"))
            .role(Role::Button)
            .aria_label(title.clone())
            .group("sidebar-tab")
            .map(|line| keys.primary(line, cx))
            .mt(px(1.))
            .pl(px(10.))
            .pr(px(4.))
            .h(px(28.))
            .gap(px(7.))
            .flex_none()
            .cursor_pointer()
            .rounded(px(8.))
            .when(selected, |d| d.bg(appearance::selected(cx)))
            .when(!selected, |d| d.hover(move |d| d.bg(hover)))
            .on_sidebar_action(cx, move |this, e: &gpui::ClickEvent, window, cx| {
                let keep = e.click_count() == 2 && preview;
                open.perform(Action::Select { keep }, this, window, cx);
            })
            .child(
                row()
                    .flex_none()
                    .w(px(18.))
                    .justify_center()
                    .text_color(cx.theme().muted_foreground)
                    .child(glyph),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .font_weight(FontWeight::MEDIUM)
                    .when(preview, |d| d.italic())
                    .child(title),
            )
            .when(tab.split, |d| {
                d.child(icon(IconName::PanelRight, 12.).text_color(cx.theme().muted_foreground))
            })
            .when(
                !target.archived() && !(self.client.is_runner() && pane.session_id().is_some()),
                |d| {
                    d.child(
                        div()
                            .opacity(if keys.show_action() { 1. } else { 0. })
                            .group_hover("sidebar-tab", |style| style.opacity(1.))
                            .child(
                                tool(format!("close-tab-{id}"), "Close tab", IconName::X, cx)
                                    .map(|button| keys.action(button, cx))
                                    .on_sidebar_action(cx, move |this, _, window, cx| {
                                        cx.stop_propagation();
                                        close.perform(Action::Close, this, window, cx);
                                    }),
                            ),
                    )
                },
            )
    }
}
