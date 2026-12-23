use super::{Inspector, InspectorEvent, data::*};
use crate::{paths, widgets::*};
use desktop_core::segment;
use desktop_ui::{column, icon, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use gpui_kit_assets::IconName as I;

impl Inspector {
    pub(super) fn info(&self, cx: &Context<Self>) -> Vec<Div> {
        let mut cards = Vec::new();
        if let Some(pr) = &self.data.git.pull_request
            && paths::web_url(&pr.url)
        {
            let title = format!("PR #{}: {}", pr.number, pr.title);
            let status = if pr.is_draft { "draft" } else { &pr.state };
            let colour = match status {
                "open" => cx.theme().success,
                "closed" => cx.theme().danger,
                "merged" => cx.theme().link,
                _ => cx.theme().muted_foreground,
            };
            let link = self
                .event("pr", InspectorEvent::OpenUrl(pr.url.clone()), cx)
                .child(div().text_color(colour).child(icon(I::GitPullRequest, 15.)))
                .child(column().min_w_0().flex_1().child(label(title)).child(
                    muted(format!("{status} · checks {}", pr.checks), cx).text_size(px(11.)),
                ));
            cards.push(self.card("Pull Request", vec![link.into_any_element()], cx));
        }
        let details = self.details(cx);
        if !details.is_empty() {
            cards.push(self.card("Details", details, cx));
        }
        self.connections(&mut cards, cx);
        self.activities(&mut cards, cx);
        self.agents(&mut cards, cx);
        if !self.cwd.is_empty()
            && (self.data.git.branch.is_some()
                || self.data.git.detached_head.is_some()
                || !self.data.changes.files.is_empty())
        {
            cards.push(self.changes(cx));
        }
        cards
    }

    pub(super) fn event(
        &self,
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
            .on_click(cx.listener(move |_, _, _, cx| {
                cx.stop_propagation();
                cx.emit(event.clone());
            }))
    }

    fn details(&self, cx: &Context<Self>) -> Vec<AnyElement> {
        let data = &self.data;
        let workspace = data
            .catalog
            .workspaces
            .iter()
            .find(|w| w.id.eq_ignore_ascii_case(&self.workspace_id));
        let chat = data.session(self.session_id.as_deref());
        let project_id = workspace
            .map(|w| &w.project_id)
            .or_else(|| chat.map(|s| &s.project_id));
        let project = data.projects.iter().find(|p| project_id == Some(&p.id));
        let checkout =
            data.catalog
                .checkouts
                .iter()
                .find(|c| c.path == self.cwd)
                .or_else(|| {
                    data.catalog.checkouts.iter().find(|c| {
                        workspace.and_then(|w| w.default_checkout_id.as_ref()) == Some(&c.id)
                    })
                });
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
        if let Some(project) = project {
            detail("Project", I::Folder, &project.name);
        } else if let Some(workspace) = workspace {
            detail("Workspace", I::Folder, &workspace.name);
        } else {
            detail("Folder", I::Folder, &self.cwd);
        }
        if let Some(branch) = data.git.branch.as_ref().or(data.git.detached_head.as_ref()) {
            detail("Branch", I::GitBranch, branch);
        }
        if let Some(name) = checkout
            .and_then(|c| c.worktree_name.as_ref())
            .or_else(|| chat?.worktree_name.as_ref())
        {
            detail("Worktree", I::FolderGit2, name);
        }
        if let Some(size) = data.size {
            detail("Size", I::HardDrive, &bytes(size));
        }
        if let Some(machine) = &data.machine {
            detail("Machine", I::Monitor, &machine.name);
        }
        rows
    }

    fn changes(&self, cx: &Context<Self>) -> Div {
        let changes = &self.data.changes;
        let count = changes.files.len();
        let mut rows = vec![
            self.event("review", InspectorEvent::OpenDiff(self.cwd.clone()), cx)
                .child(icon(I::GitCompare, 15.))
                .child(label("Review changes"))
                .child(muted(
                    format!("{count}{}", if changes.truncated { "+" } else { "" }),
                    cx,
                ))
                .child(icon(I::ChevronRight, 12.))
                .into_any_element(),
        ];
        for (ix, file) in changes.files.iter().take(self.visible_changes).enumerate() {
            let path = paths::absolute(&self.cwd, &file.path);
            let title = file.path.clone();
            let mut line = row()
                .w_full()
                .min_w_0()
                .gap(px(4.))
                .child(
                    self.event(
                        ("file-diff", ix),
                        InspectorEvent::OpenDiff(path.clone()),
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
                    self.event(("edit", ix), InspectorEvent::OpenFile(path), cx)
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
        if !self.data.subscriptions.is_empty() {
            let rows = self
                .data
                .subscriptions
                .iter()
                .map(|sub| {
                    let title = sub
                        .label
                        .as_ref()
                        .or(sub.event_title.as_ref())
                        .unwrap_or(&sub.event)
                        .clone();
                    let url = format!("/v1/plugins/events/subscriptions/{}", segment(&sub.id));
                    let summary = column()
                        .min_w_0()
                        .flex_1()
                        .gap(px(3.))
                        .child(label(title))
                        .child(
                            muted(format!("{} · {}", sub.plugin_name, sub.explained), cx)
                                .text_size(px(11.)),
                        )
                        .when_some(sub.fires_at.clone(), |s, at| {
                            s.child(muted(super::meters::date(&at), cx))
                        });
                    row()
                        .w_full()
                        .gap(px(5.))
                        .child(icon(I::Bell, 14.))
                        .child(summary)
                        .child(self.remove(url, "Remove this subscription?", cx))
                        .into_any_element()
                })
                .collect();
            cards.push(self.card("Subscriptions", rows, cx));
        }
    }

    fn agents(&self, cards: &mut Vec<Div>, cx: &Context<Self>) {
        let Some(chat) = self.data.session(self.session_id.as_deref()) else {
            return;
        };
        let agent = |session: &Session| {
            let status = session.sidebar_state.as_deref().unwrap_or("idle");
            self.event(
                format!("agent-{}", session.id),
                InspectorEvent::OpenSession(session.id.clone()),
                cx,
            )
            .child(icon(I::Bot, 15.))
            .child(
                column()
                    .min_w_0()
                    .flex_1()
                    .child(label(session.title.clone()))
                    .child(
                        muted(format!("{} · {status}", session.harness_id), cx).text_size(px(11.)),
                    ),
            )
            .child(icon(I::ChevronRight, 12.))
            .into_any_element()
        };
        if let Some(parent) = self.data.session(chat.created_by_agent_id.as_deref()) {
            cards.push(self.card("Parent", vec![agent(parent)], cx));
        }
        let children: Vec<_> = self
            .data
            .sessions
            .iter()
            .filter(|s| {
                !s.is_archived
                    && s.created_by_agent_id
                        .as_deref()
                        .is_some_and(|id| id.eq_ignore_ascii_case(&chat.id))
            })
            .map(agent)
            .collect();
        if !children.is_empty() {
            cards.push(self.card("Children", children, cx));
        }
    }
}
