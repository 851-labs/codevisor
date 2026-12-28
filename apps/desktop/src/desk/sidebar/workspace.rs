use super::{
    Action, Desk, Row,
    activity::{LeadingIcon, Status, WorkspaceActivity},
    keyboard::{Controls, Reveal, RowControls, SidebarButton, Slot},
    rows::{LEADING, Label, Trailing, action_button},
};
use desktop_core::navigation::{Pane, PullRequest, Workspace};
use desktop_ui::{SystemIcon, row};
use gpui::{
    App, Context, Div, FontWeight, Hsla, MouseButton, Stateful, Window, div, prelude::*, px,
};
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

pub(super) fn pin_menu_item(pinned: bool) -> (&'static str, IconName) {
    let (_, label, _, icon) = Button::Pin(pinned).appearance();
    (label, icon)
}

impl Button {
    fn appearance(self) -> (Slot, &'static str, &'static str, IconName) {
        match self {
            Self::Pin(false) => (Slot::Pin, "Pin", "pin", IconName::Pin),
            Self::Pin(true) => (Slot::Pin, "Unpin", "pin.slash", IconName::PinOff),
            Self::Rename => (Slot::Rename, "Rename", "pencil", IconName::Pencil),
            Self::Archive => (Slot::Archive, "Archive", "archivebox", IconName::Archive),
            Self::Restore => (
                Slot::Restore,
                "Restore",
                "arrow.uturn.backward",
                IconName::ArchiveRestore,
            ),
        }
    }

    fn clip(self, reveal: Reveal) -> Option<Div> {
        let keyboard_only = self == Self::Rename && reveal == Reveal::Pointer;
        keyboard_only.then(|| div().absolute().w(px(0.)).overflow_hidden())
    }

    fn control(
        self,
        title: &str,
        target: Row,
        keys: &mut Controls,
        cx: &Context<Desk>,
    ) -> Stateful<Div> {
        let (slot, label, symbol, icon) = self.appearance();
        let button = action_button(label, label, format!("{label} {title}"), symbol, icon, cx)
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_sidebar_action(cx, move |desk, _, w, cx| {
                cx.stop_propagation();
                self.activate(&target, desk, w, cx);
            });
        keys.named_action(slot, button, cx)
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

    fn add_actions(
        self,
        trailing: &mut Trailing,
        requested: Reveal,
        mut render: impl FnMut(Button) -> Stateful<Div>,
    ) -> Reveal {
        let mut reveal = Reveal::Idle;
        for button in self.buttons() {
            let control = render(button);
            if let Some(clip) = button.clip(requested) {
                trailing.action(clip.child(control));
            } else {
                trailing.action(control);
                reveal = requested;
            }
        }
        reveal
    }
}

pub(super) struct WorkspaceRow<'a> {
    pub owner: &'a Desk,
    pub activity: WorkspaceActivity<'a>,
    pub status: Option<Status>,
    pub workspace: &'a Workspace,
    pub target: &'a Row,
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

impl<H: AsRef<str>> LeadingIcon<H> {
    pub(super) fn render(&self, cx: &App) -> gpui::AnyElement {
        match self {
            Self::Symbol(status) => status.icon().color(status.color(cx)).into_any_element(),
            Self::Indicator(indicator) => Desk::chat_indicator(*indicator, cx),
            Self::Harness(id) => desktop_icons::chat(id.as_ref()),
            Self::WorkingTerminal => super::rows::starting(cx),
            Self::Workspace => LEADING
                .symbol("square.grid.2x2.fill", IconName::Grid2x2)
                .into_any_element(),
        }
    }
}

impl WorkspaceRow<'_> {
    fn title(&self) -> &str {
        if self.workspace.name.is_empty() {
            "Workspace"
        } else {
            &self.workspace.name
        }
    }

    fn label(
        &self,
        tabs: &super::tabs::WorkspaceTabs<'_>,
        subtitle: Subtitle,
        selected: bool,
        cx: &Context<Desk>,
    ) -> Stateful<Div> {
        let workspace = self.workspace;
        let target = if tabs.main.is_some() {
            Row::new(self.target.at.connection, workspace, tabs.main)
        } else {
            self.target.clone()
        };
        let id = format!("{}-{}", self.owner.machine.id, workspace.id);
        Label {
            title: self.title(),
            subtitle: Some(subtitle),
            archived: workspace.is_archived,
            ..Default::default()
        }
        .render(
            format!("workspace-{id}"),
            selected,
            self.mark(tabs.archive_harness, cx),
            cx,
        )
        .when_some(self.status, |line, status| {
            line.aria_description(status.title())
        })
        .on_sidebar_action(cx, move |this, _, window, cx| {
            target.perform(Action::Select { keep: false }, this, window, cx);
        })
    }

    fn mark(&self, archive_harness: Option<&str>, cx: &App) -> gpui::AnyElement {
        if let Some(harness) = archive_harness {
            return desktop_icons::chat(harness);
        }
        self.activity.leading_icon(self.status).render(cx)
    }

    pub fn render(
        &self,
        tabs: &super::tabs::WorkspaceTabs<'_>,
        subtitle: Subtitle,
        controls: RowControls<'_>,
        cx: &Context<Desk>,
    ) -> Stateful<Div> {
        let desk = self.owner;
        let ws = self.workspace;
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

        let value = row_value(controls.selected, ws.is_archived, pinned);
        let line = self
            .label(tabs, subtitle, controls.selected, cx)
            .when_some(value, |d, value| d.aria_value(value));
        let mut trailing = Trailing::default();
        if let Some(pr) = self.pull_request {
            super::git::badge(self.target, pr, &mut trailing, controls.keys, cx);
        }
        if self.show_machine {
            trailing.property(desk.machine_detail(&ws.id, cx));
        }

        let reveal = lifecycle.add_actions(&mut trailing, controls.reveal, |button| {
            let target = match (button, primary) {
                (Button::Rename, Some(pane)) => Row::new(self.target.at.connection, ws, Some(pane)),
                _ => self.target.clone(),
            };
            button.control(self.title(), target, controls.keys, cx)
        });
        controls
            .primary(line, cx)
            .children(trailing.workspace(reveal, ws.is_archived))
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

    fn icon(self) -> SystemIcon {
        match self {
            Self::Input => LEADING.symbol(
                "questionmark.bubble.fill",
                IconName::MessageCircleQuestionMark,
            ),
            Self::Approval => LEADING.symbol("hand.raised.fill", IconName::Hand),
            Self::Limited => LEADING.symbol("gauge.with.dots.needle.100percent", IconName::Gauge),
            Self::Failed => {
                LEADING.symbol("exclamationmark.triangle.fill", IconName::TriangleAlert)
            }
            Self::Waiting => LEADING.symbol("hourglass", IconName::Hourglass),
            Self::SettingUp => LEADING.symbol("hammer.fill", IconName::Hammer),
            Self::Working(_) => LEADING.symbol("bolt.fill", IconName::Zap),
        }
    }
}

#[derive(Clone)]
pub(super) struct Subtitle {
    text: String,
    status: Option<(String, Status)>,
}

impl From<String> for Subtitle {
    fn from(text: String) -> Self {
        Self { text, status: None }
    }
}

impl Subtitle {
    pub fn new(mut text: String, status: Option<(String, Status)>) -> Self {
        if status.is_some() && !text.is_empty() {
            text.insert_str(0, " · ");
        }
        Self { text, status }
    }

    pub fn has_content(&self) -> bool {
        self.status.is_some() || !self.text.is_empty()
    }

    pub fn render(self, cx: &App, selected: bool) -> Div {
        row()
            .w_full()
            .min_w_0()
            .overflow_hidden()
            .text_size(px(9.8))
            .line_height(px(13.))
            .text_color(crate::appearance::sidebar_detail(cx, selected))
            .children(
                self.status
                    .map(|(label, status)| status_label(label, status.color(cx))),
            )
            .when(!self.text.is_empty(), |line| {
                line.child(detail_label(self.text))
            })
    }
}

fn status_label(label: String, color: Hsla) -> Div {
    div()
        .flex_none()
        .whitespace_nowrap()
        .font_weight(FontWeight::MEDIUM)
        .text_color(color)
        .child(label)
}

fn detail_label(text: String) -> Div {
    div()
        .min_w_0()
        .truncate()
        .font_weight(FontWeight::SEMIBOLD)
        .child(text)
}
