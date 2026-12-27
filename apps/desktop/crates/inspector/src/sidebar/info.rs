mod layout;
#[cfg(test)]
mod tests;

use super::{Inspector, InspectorEvent, Tab, clients::Scope, place::Place};
use crate::{WorkspaceChange, paths, widgets::*};
use desktop_core::navigation::PullRequestState;
use desktop_icons::Symbol;
use desktop_ui::{Activate, column, icon, material, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{ActiveTheme, WindowExt, input, tooltip::Tooltip};
use gpui_kit_assets::IconName as I;

const DETAILS: &str = "Details";

struct Detail {
    title: &'static str,
    symbol: Symbol,
    value: SharedString,
}

fn show_changes(another_checkout: bool, repository: bool, changes: &super::data::Changes) -> bool {
    (repository && !another_checkout) || !changes.files.is_empty() || changes.truncated
}

pub(super) fn pull_request_status(
    state: PullRequestState,
    draft: bool,
    cx: &App,
) -> (&'static str, Hsla) {
    let tone = match state {
        PullRequestState::Open if draft => return ("draft", cx.theme().muted_foreground),
        PullRequestState::Open => cx.theme().success,
        PullRequestState::Closed => cx.theme().danger,
        PullRequestState::Merged => cx.theme().link,
    };
    (state.as_str(), tone)
}

impl Inspector {
    pub(super) fn info(&mut self, cx: &Context<Self>) -> Vec<Div> {
        let mut cards = Vec::new();
        if let Some(debug) = self.debug_card(cx) {
            cards.push(debug);
        }
        let place = Place::resolve(&self.data, &self.workspace_id, &self.cwd)
            .for_agent(self.agent_place.as_ref());
        let git = place.git;
        if let Some(pr) = git.and_then(|git| git.pull_request.as_ref())
            && paths::web_url(&pr.url)
        {
            let title = format!("PR #{}: {}", pr.number, pr.title);
            let (status, colour) = pull_request_status(pr.state, pr.is_draft, cx);
            let link = self
                .event(
                    format!("pr-{}", pr.number),
                    title.clone(),
                    InspectorEvent::OpenUrl(pr.url.clone()),
                    cx,
                )
                .child(div().text_color(colour).child(icon(I::GitPullRequest, 15.)))
                .child(
                    column().min_w_0().flex_1().child(label(title)).child(
                        muted(format!("{status} · checks {}", pr.checks.as_str()), cx)
                            .text_size(px(11.)),
                    ),
                );
            cards.push(self.card("Pull Request", vec![link.into_any_element()], cx));
        }
        let details = self.details(&place);
        let another_checkout = place.another_checkout;
        if !details.is_empty() {
            cards.push(self.details_card(details, cx));
        }
        self.mirrors(&mut cards, cx);
        self.automations(&mut cards, cx);
        self.activities(&mut cards, cx);
        self.agents(&mut cards, cx);
        let repository = self
            .data
            .git
            .as_ref()
            .is_some_and(|git| git.head().is_some() || self.clients.workspace.is_runner());
        if !self.cwd.is_empty() && show_changes(another_checkout, repository, &self.data.changes) {
            cards.push(self.changes(another_checkout, cx));
        }
        cards
    }

    pub(super) fn event(
        &self,
        id: impl Into<ElementId>,
        name: impl Into<SharedString>,
        event: InspectorEvent,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        self.scoped_event(Scope::Workspace, id, event, cx)
            .role(Role::Button)
            .aria_label(name)
            .focusable()
            .tab_stop(true)
            .focus_visible(|s| s.text_color(cx.theme().link))
    }

    pub(super) fn scoped_event(
        &self,
        scope: Scope,
        id: impl Into<ElementId>,
        event: InspectorEvent,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        row()
            .id(id)
            .w_full()
            .gap(px(8.))
            .min_w_0()
            .cursor_pointer()
            .hover(|s| s.text_color(cx.theme().link))
            .on_activate(cx.listener(move |this, _, window, cx| {
                cx.stop_propagation();
                if this.can_activate(cx) && !window.has_active_prompt() {
                    this.emit_scoped(scope.clone(), event.clone(), cx);
                }
            }))
    }

    fn details(&self, place: &Place<'_>) -> Vec<Detail> {
        let data = &self.data;
        let workspace = place.workspace;
        let chat = data.session(self.session_id.as_deref().filter(|_| !self.clients.split()));
        let project_id = workspace
            .map(|w| &w.project_id)
            .or_else(|| chat.map(|s| &s.project_id));
        let project = data.projects.iter().find(|p| project_id == Some(&p.id));
        let checkout = place.checkout;
        let mut rows = Vec::new();
        let mut detail = |title, symbol, text: &str| {
            if !text.is_empty() {
                rows.push(Detail {
                    title,
                    symbol,
                    value: text.to_owned().into(),
                });
            }
        };
        let folder = Symbol::System("folder", I::Folder);
        if let Some(agent) = self.agent_place.as_ref() {
            detail("Project", folder, &agent.project);
        } else if let Some(project) = project {
            detail("Project", folder, &project.name);
        } else if let Some(workspace) = workspace {
            detail("Workspace", folder, &workspace.name);
        } else {
            detail("Folder", folder, &self.cwd);
        }
        if let Some(branch) = place.git.and_then(|git| git.head()) {
            detail("Branch", Symbol::Named(I::GitBranch), &branch);
        }
        let worktree = match self.agent_place.as_ref() {
            Some(agent) => agent.worktree.as_ref(),
            None => checkout
                .and_then(|c| c.worktree_name.as_ref())
                .or_else(|| chat?.worktree_name.as_ref()),
        };
        if let Some(name) = worktree {
            detail(
                "Worktree",
                Symbol::System("arrow.trianglehead.branch", I::FolderGit2),
                name,
            );
        }
        if let Some(size) = data.size.filter(|_| {
            self.agent_place
                .as_ref()
                .is_none_or(|agent| agent.in_workspace)
        }) {
            detail(
                "Size",
                Symbol::System("internaldrive", I::HardDrive),
                &checkout_size(size),
            );
        }
        if self.available().contains(&Tab::Machine) {
            let machine = data.machine.as_ref();
            let symbol = machine.and_then(|m| m.icon.as_deref());
            if let Some(agent) = self.agent_place.as_ref() {
                let icon = symbol.filter(|_| !self.clients.split());
                detail("Machine", machine_symbol(icon), &agent.machine);
            } else if let Some(machine) = machine {
                detail("Machine", machine_symbol(symbol), &machine.name);
            }
        }
        rows
    }

    fn details_card(&self, details: Vec<Detail>, cx: &Context<Self>) -> Div {
        let expanded = !self.collapsed.contains(DETAILS);
        let header = layout::header(expanded)
            .text_color(material::secondary(cx))
            .focus_visible(|s| s.text_color(cx.theme().link))
            .on_activate(cx.listener(|this, _, window, cx| {
                cx.stop_propagation();
                if this.can_use_details(window, cx) {
                    this.toggle_section(DETAILS, cx);
                }
            }));
        layout::section().child(header).when(expanded, |card| {
            let rows = details
                .into_iter()
                .map(|detail| detail.button(cx).into_any_element());
            let colors = layout::colors(material::label(cx));
            card.child(layout::body(rows, colors))
        })
    }

    fn can_use_details(&self, window: &mut Window, cx: &mut App) -> bool {
        self.tab == Tab::Info
            && self.can_activate(cx)
            && !window.has_active_prompt()
            && !window.has_active_dialog(cx)
    }

    fn copy_detail(&self, value: &str, window: &mut Window, cx: &mut Context<Self>) {
        cx.stop_propagation();
        if !self.collapsed.contains(DETAILS) && self.can_use_details(window, cx) {
            copy(value, cx);
        }
    }

    fn changes(&self, another_checkout: bool, cx: &Context<Self>) -> Div {
        let changes = &self.data.changes;
        let count = changes.files.len();
        let review = if another_checkout {
            "Review workspace changes"
        } else {
            "Review changes"
        };
        let mut rows = vec![
            self.event(
                "review",
                review,
                InspectorEvent::Changes(WorkspaceChange::Review),
                cx,
            )
            .child(icon(I::GitCompare, 15.))
            .child(label(review))
            .when(!self.clients.workspace.is_runner(), |row| {
                row.child(muted(
                    format!("{count}{}", if changes.truncated { "+" } else { "" }),
                    cx,
                ))
            })
            .child(icon(I::ChevronRight, 12.))
            .into_any_element(),
        ];
        for file in changes.files.iter().take(self.visible_changes) {
            let path = file.path.clone();
            let title = file.path.clone();
            let mut line = row()
                .id(format!("change-{path}"))
                .w_full()
                .min_w_0()
                .gap(px(4.))
                .child(
                    self.event(
                        "file-diff",
                        format!("View diff for {path}"),
                        InspectorEvent::Changes(WorkspaceChange::Diff(path.clone())),
                        cx,
                    )
                    .flex_1()
                    .child(label(file.path.clone()))
                    .tooltip(move |win, cx| Tooltip::new(title.clone()).build(win, cx)),
                )
                .child(
                    div()
                        .text_color(cx.theme().success)
                        .child(format!("+{}", file.added)),
                )
                .child(
                    div()
                        .text_color(cx.theme().danger)
                        .child(format!("−{}", file.removed)),
                );
            if let Some(id) = &file.session_id {
                line = line.child(
                    self.event(
                        format!("author-{id}"),
                        format!("Open chat for {path}"),
                        InspectorEvent::OpenSession(id.clone()),
                        cx,
                    )
                    .w(px(16.))
                    .child(icon(I::MessageSquare, 12.)),
                );
            }
            if file.status.as_deref() != Some("deleted") {
                line = line.child(
                    self.event(
                        "edit",
                        format!("Edit {path}"),
                        InspectorEvent::Changes(WorkspaceChange::Edit(path)),
                        cx,
                    )
                    .w(px(16.))
                    .child(icon(I::FilePen, 13.)),
                );
            }
            rows.push(line.into_any_element());
        }
        if count > self.visible_changes {
            rows.push(
                button(
                    "show-more",
                    format!("Show more · {} remaining", count - self.visible_changes),
                    false,
                    cx,
                )
                .on_click(cx.listener(|this, _, _, cx| {
                    this.visible_changes += 30;
                    cx.notify();
                }))
                .into_any_element(),
            );
        }
        self.card("Changes", rows, cx)
    }
}

impl Detail {
    fn button(self, cx: &Context<Inspector>) -> Stateful<Div> {
        let Self {
            title,
            symbol,
            value,
        } = self;
        let tip = format!("{title} · {value}\nClick to copy");
        let clicked = value.clone();
        layout::detail_row()
            .id(title)
            .role(Role::Button)
            .aria_label(format!("Copy {title}"))
            .aria_value(value.clone())
            .focusable()
            .tab_stop(true)
            .focus_visible(|s| s.text_color(cx.theme().link))
            .cursor_pointer()
            .text_color(material::label(cx))
            .child(layout::glyph(symbol, material::secondary(cx)))
            .child(label(value.clone()))
            .tooltip(move |win, cx| Tooltip::new(tip.clone()).build(win, cx))
            .on_activate(cx.listener(move |this, _, window, cx| {
                this.copy_detail(&clicked, window, cx);
            }))
            .on_action(cx.listener(move |this, _: &input::Copy, window, cx| {
                this.copy_detail(&value, window, cx);
            }))
    }
}

fn machine_symbol(name: Option<&str>) -> Symbol {
    match name {
        Some("cloud.fill") => desktop_icons::machine(Some("cloud")),
        _ => desktop_icons::machine(name),
    }
}

fn checkout_size(bytes: u64) -> String {
    match bytes {
        0 => return "Zero bytes".into(),
        1 => return "1 byte".into(),
        2..1000 => return format!("{bytes} bytes"),
        _ => {}
    }

    let mut value = bytes as f64;
    for (unit, scale) in [
        ("kB", 1.),
        ("MB", 10.),
        ("GB", 100.),
        ("TB", 100.),
        ("PB", 100.),
        ("EB", 100.),
    ] {
        value /= 1000.;
        let rounded = (value * scale).round_ties_even() / scale;
        if rounded < 1000. {
            return format!("{rounded} {unit}");
        }
    }
    unreachable!()
}
