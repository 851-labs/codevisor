use super::{Inspector, InspectorEvent, clients::Scope, place::Place};
use crate::{WorkspaceChange, paths, widgets::*};
use desktop_core::{navigation::PullRequestState, segment};
use desktop_ui::{column, icon, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use gpui_kit_assets::IconName as I;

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
                .event("pr", InspectorEvent::OpenUrl(pr.url.clone()), cx)
                .child(div().text_color(colour).child(icon(I::GitPullRequest, 15.)))
                .child(
                    column().min_w_0().flex_1().child(label(title)).child(
                        muted(format!("{status} · checks {}", pr.checks.as_str()), cx)
                            .text_size(px(11.)),
                    ),
                );
            cards.push(self.card("Pull Request", vec![link.into_any_element()], cx));
        }
        let details = self.details(&place, cx);
        let another_checkout = place.another_checkout;
        if !details.is_empty() {
            cards.push(self.card("Details", details, cx));
        }
        self.connections(&mut cards, cx);
        self.automations(&mut cards, cx);
        self.activities(&mut cards, cx);
        self.agents(&mut cards, cx);
        let repository = self
            .data
            .git
            .as_ref()
            .is_some_and(|git| git.head().is_some() || self.clients.workspace.is_runner());
        if !self.cwd.is_empty() && (repository || !self.data.changes.files.is_empty()) {
            cards.push(self.changes(another_checkout, cx));
        }
        cards
    }

    pub(super) fn event(
        &self,
        id: impl Into<ElementId>,
        event: InspectorEvent,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        self.scoped_event(Scope::Workspace, id, event, cx)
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
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.emit_scoped(scope.clone(), event.clone(), cx);
            }))
    }

    fn details(&self, place: &Place<'_>, cx: &Context<Self>) -> Vec<AnyElement> {
        let data = &self.data;
        let workspace = place.workspace;
        let chat = data.session(self.session_id.as_deref().filter(|_| !self.clients.split()));
        let project_id = workspace
            .map(|w| &w.project_id)
            .or_else(|| chat.map(|s| &s.project_id));
        let project = data.projects.iter().find(|p| project_id == Some(&p.id));
        let checkout = place.checkout;
        let mut rows = Vec::new();
        let mut detail = |key: &'static str, glyph: I, text: &str| {
            if text.is_empty() {
                return;
            }
            let value = text.to_owned();
            let tip = format!("{key} · {value}\nClick to copy");
            rows.push(
                row()
                    .id(key)
                    .w_full()
                    .gap(px(10.))
                    .cursor_pointer()
                    .child(
                        row()
                            .w(px(20.))
                            .justify_center()
                            .text_color(cx.theme().muted_foreground)
                            .child(icon(glyph, 15.)),
                    )
                    .child(label(value.clone()))
                    .tooltip(move |win, cx| Tooltip::new(tip.clone()).build(win, cx))
                    .on_click(move |_, _, cx| copy(value.clone(), cx))
                    .into_any_element(),
            );
        };
        if let Some(agent) = self.agent_place.as_ref() {
            detail("Project", I::Folder, &agent.project);
        } else if let Some(project) = project {
            detail("Project", I::Folder, &project.name);
        } else if let Some(workspace) = workspace {
            detail("Workspace", I::Folder, &workspace.name);
        } else {
            detail("Folder", I::Folder, &self.cwd);
        }
        if let Some(branch) = place.git.and_then(|git| git.head()) {
            detail("Branch", I::GitBranch, &branch);
        }
        let worktree = match self.agent_place.as_ref() {
            Some(agent) => agent.worktree.as_ref(),
            None => checkout
                .and_then(|c| c.worktree_name.as_ref())
                .or_else(|| chat?.worktree_name.as_ref()),
        };
        if let Some(name) = worktree {
            detail("Worktree", I::FolderGit2, name);
        }
        if let Some(size) = data.size.filter(|_| {
            self.agent_place
                .as_ref()
                .is_none_or(|agent| agent.in_workspace)
        }) {
            detail("Size", I::HardDrive, &bytes(size));
        }
        if let Some(agent) = self.agent_place.as_ref() {
            detail("Machine", I::Monitor, &agent.machine);
        } else if let Some(machine) = &data.machine {
            detail("Machine", I::Monitor, &machine.name);
        }
        rows
    }

    fn changes(&self, another_checkout: bool, cx: &Context<Self>) -> Div {
        let changes = &self.data.changes;
        let count = changes.files.len();
        let mut rows = vec![
            self.event(
                "review",
                InspectorEvent::Changes(WorkspaceChange::Review),
                cx,
            )
            .child(icon(I::GitCompare, 15.))
            .child(label(if another_checkout {
                "Review workspace changes"
            } else {
                "Review changes"
            }))
            .when(!self.clients.workspace.is_runner(), |row| {
                row.child(muted(
                    format!("{count}{}", if changes.truncated { "+" } else { "" }),
                    cx,
                ))
            })
            .child(icon(I::ChevronRight, 12.))
            .into_any_element(),
        ];
        for (ix, file) in changes.files.iter().take(self.visible_changes).enumerate() {
            let path = file.path.clone();
            let title = file.path.clone();
            let mut line = row()
                .w_full()
                .min_w_0()
                .gap(px(4.))
                .child(
                    self.event(
                        ("file-diff", ix),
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
                    self.event(("author", ix), InspectorEvent::OpenSession(id.clone()), cx)
                        .w(px(16.))
                        .child(icon(I::MessageSquare, 12.)),
                );
            }
            if file.status.as_deref() != Some("deleted") {
                line = line.child(
                    self.event(
                        ("edit", ix),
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

    fn connections(&self, cards: &mut Vec<Div>, cx: &Context<Self>) {
        if !self.data.mirrors.is_empty() {
            let rows = self
                .data
                .mirrors
                .iter()
                .enumerate()
                .map(|(ix, mirror)| {
                    let url = paths::workspace(
                        &self.workspace_id,
                        &format!("mirrors/{}", segment(&mirror.machine.machine_id)),
                    );
                    let state = mirror.error.as_deref().unwrap_or(&mirror.state);
                    row()
                        .gap(px(6.))
                        .w_full()
                        .child(icon(I::Monitor, 14.))
                        .child(
                            column()
                                .flex_1()
                                .min_w_0()
                                .child(label(mirror.machine.name.clone()))
                                .child(muted(state.to_owned(), cx).text_size(px(11.))),
                        )
                        .when_some(mirror.path.clone(), |s, path| {
                            s.child(
                                tool(("copy", ix), I::Copy, "Copy mirror path", cx)
                                    .on_click(move |_, _, cx| copy(path.clone(), cx)),
                            )
                        })
                        .child(self.remove(url, "Remove mirrored files from this machine?", cx))
                        .into_any_element()
                })
                .collect();
            cards.push(self.card("Mirrors", rows, cx));
        }
    }
}
