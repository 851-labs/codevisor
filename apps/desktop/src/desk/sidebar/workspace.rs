use super::keyboard::{Controls, SidebarButton, Slot};
use super::{
    Action, Desk, Row,
    activity::{Status, WorkspaceActivity},
};
use crate::controls::tool;
use desktop_core::navigation::{Pane, PullRequest, Workspace};
use desktop_ui::{icon, row};
use gpui::{
    App, Context, Div, HighlightStyle, Hsla, MouseButton, Stateful, StyledText, Window, div,
    prelude::*, px,
};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Button {
    Pin(bool),
    Rename,
    Archive,
    Restore,
}

impl Button {
    fn appearance(self) -> (Slot, &'static str, IconName) {
        match self {
            Self::Pin(false) => (Slot::Pin, "Pin", IconName::Pin),
            Self::Pin(true) => (Slot::Pin, "Unpin", IconName::PinOff),
            Self::Rename => (Slot::Rename, "Rename", IconName::Pencil),
            Self::Archive => (Slot::Archive, "Archive", IconName::Archive),
            Self::Restore => (Slot::Restore, "Restore", IconName::ArchiveRestore),
        }
    }

    fn activate(self, target: &Row, desk: &mut Desk, window: &mut Window, cx: &mut Context<Desk>) {
        match self {
            Self::Pin(was_pinned) => target.perform(Action::Pin { was_pinned }, desk, window, cx),
            Self::Rename => target.rename(desk, window, cx),
            Self::Archive => target.archive(desk, window, cx),
            Self::Restore => target.perform(Action::Restore, desk, window, cx),
        }
    }
}

#[derive(Clone, Copy)]
enum Lifecycle {
    Fixed,
    Active {
        pin: Option<bool>,
        rename: bool,
        archive: bool,
    },
    Archived {
        restore: bool,
    },
}

impl Lifecycle {
    fn buttons(self) -> impl Iterator<Item = Button> {
        match self {
            Self::Fixed => [None; 3],
            Self::Archived { restore } => [restore.then_some(Button::Restore), None, None],
            Self::Active {
                pin,
                rename,
                archive,
            } => [
                pin.map(Button::Pin),
                rename.then_some(Button::Rename),
                archive.then_some(Button::Archive),
            ],
        }
        .into_iter()
        .flatten()
    }
}

pub(super) struct WorkspaceRow<'a> {
    pub owner: &'a Desk,
    pub activity: WorkspaceActivity<'a>,
    pub status: Option<Status>,
    pub workspace: &'a Workspace,
    pub target: &'a Row,
    pub selected: bool,
    pub main: Option<&'a Pane>,
    pub pull_request: Option<&'a PullRequest>,
    pub show_machine: bool,
    pub can_pin: bool,
}

fn row_value(selected: bool, archived: bool, pinned: bool) -> Option<&'static str> {
    match (selected, archived, pinned) {
        (true, true, _) => Some("Selected, Archived"),
        (false, true, _) => Some("Archived"),
        (true, false, true) => Some("Selected, Pinned"),
        (false, false, true) => Some("Pinned"),
        (true, false, false) => Some("Selected"),
        (false, false, false) => None,
    }
}

impl WorkspaceRow<'_> {
    fn label(
        &self,
        tabs: &super::tabs::WorkspaceTabs<'_>,
        subtitle: Subtitle,
        cx: &Context<Desk>,
    ) -> gpui::Stateful<Div> {
        let workspace = self.workspace;
        let target = if tabs.main.is_some() {
            Row::new(self.target.at.connection, workspace, tabs.main)
        } else {
            self.target.clone()
        };
        let id = format!("{}-{}", self.owner.machine.id, workspace.id);
        let unread = matches!(self.activity, WorkspaceActivity::Chat(chat)
            if (chat.unread_count > 0 || chat.display_state() == "unread") &&
                (chat.is_detached || chat.created_by_agent_id.is_none() || chat.created_by_agent_machine_id.is_none()));
        let mark = match self.status {
            Some(Status::SettingUp | Status::Working(_)) => super::rows::starting(cx),
            Some(status) if status != Status::Waiting || !unread => icon(status.icon(), 16.)
                .text_color(status.color(cx))
                .into_any_element(),
            _ if unread => icon(IconName::CircleDot, 16.)
                .text_color(cx.theme().primary)
                .into_any_element(),
            _ => {
                let mark = match self.activity {
                    _ if workspace.is_archived => icon(IconName::Archive, 16.),
                    WorkspaceActivity::Chat(session) => {
                        desktop_icons::harness(&session.harness_id, 16.)
                    }
                    _ => icon(IconName::Grid2x2, 16.),
                };
                mark.text_color(cx.theme().muted_foreground)
                    .into_any_element()
            }
        };
        super::rows::sidebar_row(
            format!("workspace-{id}"),
            &workspace.name,
            subtitle,
            self.selected,
            mark,
            cx,
        )
        .when_some(self.status, |line, status| {
            line.aria_description(status.title())
        })
        .on_sidebar_action(cx, move |this, _, window, cx| {
            target.perform(Action::Select { keep: false }, this, window, cx);
        })
    }

    pub fn render(
        &self,
        tabs: &super::tabs::WorkspaceTabs<'_>,
        subtitle: Subtitle,
        keys: &mut Controls,
        cx: &Context<Desk>,
    ) -> Stateful<Div> {
        let desk = self.owner;
        let ws = self.workspace;
        let line = self
            .label(tabs, subtitle, cx)
            .when_some(self.pull_request, |line, pr| {
                line.child(super::git::badge(self.target, pr, keys, cx))
            })
            .when(self.show_machine, |line| {
                line.child(desk.machine_detail(&ws.id, cx))
            });
        let runner = desk.client.is_runner();
        let pinned = desk.state.pinned.contains(&ws.id);
        let available = !desk.loading && desk.offline.is_none();
        let idle = !desk.archives.active(&ws.id);
        let primary = self
            .main
            .filter(|p| runner && ws.main_session_id.as_ref() == Some(&p.id));
        let lifecycle = if !available {
            Lifecycle::Fixed
        } else if ws.is_archived {
            Lifecycle::Archived {
                restore: !runner && idle,
            }
        } else {
            let manage = !runner || desk.runner_project().is_some();
            Lifecycle::Active {
                pin: self.can_pin.then_some(pinned),
                rename: manage && (!runner || primary.is_some()),
                archive: manage && idle,
            }
        };
        let mut line = line.when_some(
            row_value(self.selected, ws.is_archived, pinned),
            |d, value| d.aria_value(value),
        );
        let mut tools = row()
            .id("workspace-actions")
            .flex_none()
            .justify_end()
            .overflow_hidden()
            .w_0();
        let mut width = 0.;
        for button in lifecycle.buttons() {
            let target = match (button, primary) {
                (Button::Rename, Some(pane)) => Row::new(self.target.at.connection, ws, Some(pane)),
                _ => self.target.clone(),
            };
            let (slot, label, icon) = button.appearance();
            let control = tool(label, label, icon, cx)
                .aria_label(format!("{label} {}", ws.name))
                .size(px(22.))
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_sidebar_action(cx, move |desk, _, w, cx| {
                    cx.stop_propagation();
                    button.activate(&target, desk, w, cx);
                });
            tools = tools.child(keys.named_action(slot, control, cx));
            width += 22.;
        }
        if width > 0. {
            let tools = tools
                .when(keys.show_action(), |t| t.w(px(width)))
                .group_hover("workspace-row", |t| t.w(px(width)));
            line = line.group("workspace-row").child(tools);
        }
        line
    }
}

impl Row {
    pub(super) fn rename(&self, source: &mut Desk, window: &mut Window, cx: &mut Context<Desk>) {
        if self.owner(source, cx).is_none() {
            return;
        }
        if let Some(pane) = self.pane_id() {
            source.rename_chat_on(self.at.connection, pane, window, cx);
        } else {
            source.rename_workspace_on(self.at.connection, &self.at.workspace, window, cx);
        }
    }

    pub(super) fn archive(&self, source: &mut Desk, window: &mut Window, cx: &mut Context<Desk>) {
        if !self.archived() && self.owner(source, cx).is_some() {
            source.archive_workspace_on(self.at.connection, &self.at.workspace, window, cx);
        }
    }
}

impl Status {
    fn color(self, cx: &App) -> Hsla {
        let colors = cx.global::<crate::appearance::SidebarInk>();
        match self {
            Self::Input | Self::Approval | Self::Limited => colors.attention,
            Self::Failed => colors.failure,
            _ => colors.secondary,
        }
    }

    fn icon(self) -> IconName {
        match self {
            Self::Input => IconName::MessageCircleQuestionMark,
            Self::Approval => IconName::Hand,
            Self::Limited => IconName::Gauge,
            Self::Failed => IconName::TriangleAlert,
            Self::Waiting => IconName::Hourglass,
            Self::SettingUp => IconName::Hammer,
            Self::Working(_) => IconName::Zap,
        }
    }
}

pub(super) struct Subtitle {
    pub text: String,
    prefix: Option<(usize, Hsla)>,
}

impl From<String> for Subtitle {
    fn from(text: String) -> Self {
        Self { text, prefix: None }
    }
}

impl Subtitle {
    pub fn new(text: String, label: Option<&str>, status: Option<Status>, cx: &App) -> Self {
        let prefix = label
            .zip(status)
            .filter(|(s, _)| text.starts_with(s))
            .map(|(s, status)| (s.len(), status.color(cx)));
        Self { text, prefix }
    }

    pub fn render(self, cx: &App) -> Div {
        let highlights = self.prefix.map(|(n, color)| {
            (
                0..n,
                HighlightStyle {
                    color: Some(color),
                    font_weight: Some(gpui::FontWeight::MEDIUM),
                    ..Default::default()
                },
            )
        });
        div()
            .text_size(px(11.))
            .line_height(px(13.))
            .text_color(cx.global::<crate::appearance::SidebarInk>().secondary)
            .truncate()
            .child(StyledText::new(self.text).with_highlights(highlights))
    }
}
