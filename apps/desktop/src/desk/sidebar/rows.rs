mod layout;
mod saved;
use super::keyboard::{Controls, Frame, Key, RowControls, SidebarButton};
use super::{
    Action, Desk, Id, Menu, Row,
    drag::{Caption, Regions},
    groups,
    tabs::{ProjectNames, SidebarTab},
    workspace::{Subtitle, WorkspaceRow},
};
use crate::{
    desk::pending::PendingRow,
    profile::{RowDetail, ServerState},
};
use desktop_ui::{icon, muted, row};
use gpui::{
    Animation, AnimationExt, App, Context, Div, MouseButton, Role, Stateful, prelude::*, px,
};
use gpui_component::{ActiveTheme, menu::ContextMenuExt, tooltip::Tooltip};
use gpui_kit_assets::IconName;
use layout::accessory;
pub(super) use layout::{LEADING, Label, TRAILING, Trailing, action_button};
use std::{cell::LazyCell, time::Duration};

const INDENT: f32 = 8.;

fn machine_detail(
    server: &str,
    name: &str,
    symbol: desktop_icons::Symbol,
    id: impl std::fmt::Display,
    cx: &App,
) -> Stateful<Div> {
    let name = name.to_owned();
    TRAILING
        .frame(TRAILING.render(symbol), cx)
        .id(format!("machine-{server}-{id}"))
        .role(Role::Label)
        .aria_label(format!("On {name}"))
        .tooltip(move |w, cx| Tooltip::new(name.clone()).build(w, cx))
}

fn sidebar_row(
    id: String,
    title: &str,
    subtitle: impl Into<Subtitle>,
    selected: bool,
    mark: impl IntoElement,
    cx: &App,
) -> Stateful<Div> {
    Label {
        title,
        subtitle: Some(subtitle.into()),
        ..Default::default()
    }
    .render(id, selected, mark, cx)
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

pub(super) fn starting(cx: &App) -> gpui::AnyElement {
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
        clock: &mut super::elapsed::Clock,
        cx: &Context<Self>,
    ) -> Vec<gpui::AnyElement> {
        let mut elements = Vec::new();
        let mut regions = Regions::default();
        let listing = self.listing(cx);
        let indices = self.sidebar_indices(cx);
        let projects = LazyCell::new(|| {
            ProjectNames::new(
                indices
                    .iter()
                    .map(|(&server, (desk, _))| (server, &desk.nav)),
            )
        });
        let statuses = super::activity::StatusIndex::new(&indices, cx);
        let lookup = |server: &str, connection, id: &str| {
            let (owner, index) = indices.get(server)?;
            if owner.client.connection_id() != connection {
                return None;
            }
            index.session(server, id)
        };
        let state = &self.sidebar_host(cx).state;
        let machine_details = state.row_details.contains(&RowDetail::Machine);
        let mut git_rows = self.git_rows(state);
        let offset = new_chat_index + 1;
        let mut target_index = listing.new_chat_selected.then_some(new_chat_index);
        for group in &listing.groups {
            let closed = group.closed;
            let show_machine = machine_details && !listing.names_machine(group);
            let enter = elements.is_empty() && listing.new_chat_selected;
            let keys = frame.row(Key::Header(group.id.clone()), enter, cx);
            regions.header(offset + elements.len(), &group.id);
            elements.push(self.section_header(group, elements.is_empty(), keys, cx));
            for item in listing.visible_rows(group) {
                let focused = item.selected;
                let depth = item.depth;
                regions.boundary(offset + elements.len(), depth);
                let indent = (depth.min(6) + usize::from(group.id.nested())) as f32 * INDENT;
                let position = |line: Stateful<Div>| line.mt(px(1.)).ml(px(indent));
                let workspace = match item.entry {
                    groups::Entry::Saved(saved) => {
                        let show_project = !matches!(group.id, Id::Project(_))
                            && state.row_details.contains(&RowDetail::Project);
                        let line = self.saved_row(saved, show_project, show_machine, frame, cx);
                        elements.push(position(line).into_any_element());
                        continue;
                    }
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
                let activity = index.activity.for_workspace(desk, workspace, lookup);
                let status = statuses.resolve(activity);
                let label = groups::row_status(state, status)
                    .map(|status| (clock.label(status).into_owned(), status));
                let text = groups::subtitle(
                    state,
                    workspace,
                    &group.id,
                    || projects.name(workspace),
                    git.branch.as_deref(),
                );
                let controls = frame.entry(
                    Key::Workspace(connection, workspace.id.clone()),
                    selected,
                    self,
                    cx,
                );
                let subtitle = Subtitle::new(text, label);
                let can_pin = listing.tree.can_pin(&workspace.server_id, &workspace.id);
                let line = WorkspaceRow {
                    owner: desk,
                    activity,
                    status,
                    workspace,
                    target: &target,
                    main: if desk.client.is_runner() {
                        index.main_chat(workspace)
                    } else {
                        None
                    },
                    pull_request: git.pull_request,
                    show_machine,
                    can_pin,
                }
                .render(&tabs, subtitle.clone(), controls, cx);
                let line = position(line);
                let parent = listing.tree.parent(super::tree::key(workspace));
                let line = if workspace.is_archived
                    || desk.client.is_runner()
                    || (parent.is_some() && depth == 0)
                {
                    line
                } else {
                    let parent = parent.map(|ws| {
                        let peer = indices[ws.server_id.as_str()].0;
                        Row::new(peer.client.connection_id(), ws, None)
                    });
                    let item = regions.workspace(
                        offset + elements.len(),
                        depth,
                        &group.id,
                        &target,
                        parent,
                        can_pin,
                    );
                    self.draggable(
                        line,
                        item,
                        Caption::Workspace {
                            title: workspace.name.clone(),
                            subtitle,
                            mark: activity.leading_icon(status).owned(),
                        },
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
                    let glyph = desk.pane_icon_with(tab.pane, LEADING.glyph.into(), cx, lookup);
                    let guest = if machine_details {
                        desk.tab_guest(tab.pane, &indices)
                    } else {
                        None
                    };
                    let controls = frame.entry(
                        Key::Tab(connection, workspace.id.clone(), tab.pane.id.clone()),
                        focused && tab.selected,
                        self,
                        cx,
                    );
                    let line = desk
                        .tab_row(&tab, &row, glyph, guest, controls, cx)
                        .ml(px(indent + INDENT));
                    let line = if !workspace.is_archived
                        && let Some(layout) = desk.state.layouts.get(&workspace.id)
                        && let Some(tree) = layout.tabs.iter().find(|t| t.contains(&tab.pane.id))
                    {
                        let tab_id = layout.tab_id(tree).to_string();
                        self.draggable(
                            line,
                            regions.tab(offset + elements.len(), &row, tab_id),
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
                            line.context_menu(move |m, w, cx| menu.tab(&row, m, w, cx))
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
                            let Some(limit) = desk.listing(cx).next_archive_limit() else {
                                return;
                            };
                            desk.sections.limit = limit;
                            cx.notify();
                        })
                        .into_any_element(),
                );
            }
        }
        if !self.sections.awaiting_order() {
            self.sections
                .reveal
                .update(&self.sections.scroll, target_index);
        }
        self.sections
            .drag
            .install(regions.finish(offset + elements.len()));
        git_rows.finish(cx);
        elements
    }

    pub(super) fn machine_detail(&self, id: impl std::fmt::Display, cx: &App) -> Stateful<Div> {
        machine_detail(
            &self.machine.id,
            &self.machine.name,
            self.machine_symbol(),
            id,
            cx,
        )
    }

    fn tab_row(
        &self,
        tab: &SidebarTab<'_>,
        target: &Row,
        glyph: gpui::AnyElement,
        guest: Option<&Desk>,
        controls: RowControls<'_>,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        let pane = tab.pane;
        let title = self.pane_title(pane);
        let id = format!("{}-{}", self.machine.id, pane.id);
        let open = target.clone();
        let preview = self
            .state
            .preview(&pane.workspace_id)
            .is_some_and(|p| p.pane == pane.id);
        let line = Label {
            title,
            preview,
            ..Default::default()
        }
        .render(format!("tab-{id}"), controls.selected, glyph, cx)
        .mt(px(1.))
        .on_sidebar_action(cx, move |this, e, window, cx| {
            let keep = e.click_count() == 2 && preview;
            open.perform(Action::Select { keep }, this, window, cx);
        });
        let mut trailing = Trailing::default();
        if tab.split {
            trailing.property(accessory("rectangle.split.2x1", IconName::Columns2, cx));
        }
        if let Some(guest) = guest {
            trailing.property(guest.machine_detail(&pane.id, cx));
        }
        let fixed = target.archived() || (self.client.is_runner() && pane.session_id().is_some());
        if !fixed {
            let close = target.clone();
            let button = action_button(
                format!("close-tab-{id}"),
                "Close tab",
                format!("Close {title}"),
                "xmark",
                IconName::X,
                cx,
            )
            .on_mouse_down(MouseButton::Left, |_, window, cx| {
                window.prevent_default();
                cx.stop_propagation();
            })
            .on_sidebar_action(cx, move |this, _, window, cx| {
                cx.stop_propagation();
                close.perform(Action::Close, this, window, cx);
            });
            trailing.action(controls.keys.action(button, cx));
        }
        controls
            .primary(line, cx)
            .children(trailing.layout(controls.reveal, false))
    }
}
