use super::{
    Command::*,
    Desk, Direction,
    destinations::{quiet, workspace_title},
    palette::{Catalog, Entry, Target, command},
};
use crate::{
    desk::panels::Side,
    picker::{Choice, Glyph},
};
use desktop_inspector::InspectorTab;
use desktop_settings::SettingsTab;
use gpui::{App, Window};
use gpui_kit_assets::IconName as I;

impl Desk {
    pub(super) fn palette_catalog(&self, window: &mut Window, cx: &mut App) -> Catalog {
        let mut catalog = Catalog::new(self.client.is_runner());
        let state = self.menu_state(cx);
        let workspace = self.workspace().filter(|ws| !ws.is_archived);
        if let Some(ws) = workspace.filter(|_| self.bots.is_none()) {
            let pin =
                (!quiet(self.nav.main_session(ws))).then(|| self.state.pinned.contains(&ws.id));
            catalog.section(workspace_title(ws), workspace_commands(&ws.id, pin, cx));
        }
        catalog.section("General", general(cx));
        catalog.section(
            "Navigation",
            navigation(self.bots.is_some())
                .filter(|(action, _, _)| state.allows(*action))
                .map(|(action, title, icon)| command(action, title, icon, cx)),
        );
        catalog.section("View", self.view_commands(workspace.is_some(), cx));
        if let Some(pane) = self.current().filter(|p| self.can_rename_chat(p, cx)) {
            catalog.section(
                "Chat",
                [(
                    Choice::new("Rename Chat…", I::Pencil),
                    Target::RenameChat(pane.id.clone()),
                )],
            );
        }
        if workspace.is_some() {
            let owner = self.current().and_then(|pane| self.chat_owner(pane, cx));
            let harness = owner.as_ref().map(|(_, chat)| chat.harness_id.as_str());
            catalog.section("Inspector", inspector_tabs(harness));
        }
        self.pane_commands(&mut catalog, window, cx);
        if self.layout().is_some() {
            catalog.section(
                "Tabs & Splits",
                layout_commands(cx).into_iter().filter(|(_, target)| {
                    matches!(target, Target::Command(action)
                        if (workspace.is_some() || matches!(action, NextTab | PreviousTab))
                            && state.allows(*action))
                }),
            );
        }
        catalog.developer(
            self.features
                .read(cx)
                .developer_mode()
                .then(|| state.debug_title()),
            cx,
        );
        self.palette_destinations(&mut catalog, cx);
        catalog
    }

    fn view_commands(&self, has_workspace: bool, cx: &App) -> Vec<Entry> {
        let mut entries = Vec::new();
        for (side, action, name, icon) in [
            (Side::Sidebar, ToggleSidebar, "Sidebar", I::PanelLeft),
            (Side::Inspector, ToggleInspector, "Inspector", I::PanelRight),
        ] {
            if side == Side::Inspector && !has_workspace {
                continue;
            }
            let visible = self.panels.visible(side, &self.state);
            let verb = if visible { "Hide" } else { "Show" };
            let (item, target) = command(action, &format!("{verb} {name}"), icon, cx);
            entries.push((item.alias(&format!("Toggle {name}")), target));
        }
        entries
    }
}

fn workspace_commands(id: &str, pin: Option<bool>, cx: &App) -> Vec<Entry> {
    let mut entries = Vec::new();
    if let Some(pinned) = pin {
        let (title, icon) = if pinned {
            ("Unpin Workspace", I::PinOff)
        } else {
            ("Pin Workspace", I::Pin)
        };
        entries.push(command(Pin, title, icon, cx));
    }
    entries.push((
        Choice::new("Rename Workspace…", I::Pencil),
        Target::Rename(id.into()),
    ));
    entries.push(command(Archive, "Archive Workspace", I::Archive, cx));
    entries
}

fn general(cx: &App) -> impl Iterator<Item = Entry> + use<> {
    [
        command(NewChat, "New Chat", I::SquarePen, cx),
        command(NewBot, "New Bot…", I::Bot, cx),
    ]
    .into_iter()
    .chain(application(true, cx))
}

pub(super) fn application(projects: bool, cx: &App) -> impl Iterator<Item = Entry> + use<> {
    let (settings, target) = command(Settings, "Settings…", I::Settings, cx);
    projects
        .then(|| command(NewProject, "New Project…", I::FolderPlus, cx))
        .into_iter()
        .chain([
            (settings.alias("Preferences").alias("Prefs"), target),
            command(
                ShowSettings(SettingsTab::Shortcuts),
                "Keyboard Shortcuts…",
                I::Keyboard,
                cx,
            ),
            command(
                ShowSettings(SettingsTab::Updates),
                "Check for Updates…",
                I::CircleArrowDown,
                cx,
            ),
        ])
}

fn navigation(bots: bool) -> impl Iterator<Item = (super::Command, &'static str, I)> {
    let history = [
        (Back, "Back", I::ChevronLeft),
        (Forward, "Forward", I::ChevronRight),
    ];
    let mode = if bots {
        [
            (Code, "Switch to Code", I::Code),
            (PreviousItem, "Previous Bot", I::ArrowUp),
            (NextItem, "Next Bot", I::ArrowDown),
        ]
    } else {
        [
            (Bots, "Switch to Bots", I::Bot),
            (PreviousWorkspace, "Previous Workspace", I::ArrowUp),
            (NextWorkspace, "Next Workspace", I::ArrowDown),
        ]
    };
    history.into_iter().chain(mode)
}

fn inspector_tabs(harness: Option<&str>) -> impl Iterator<Item = Entry> {
    use InspectorTab::*;
    [
        (Info, "Info", I::Info),
        (Harness, "Harness", I::Sparkles),
        (Machine, "Machine", I::Monitor),
        (Media, "Media", I::Images),
        (Links, "Links", I::Link),
        (Files, "Files", I::Folder),
    ]
    .into_iter()
    .filter_map(move |(tab, name, icon)| {
        let glyph = if tab == Harness {
            Glyph::Harness(harness?.into())
        } else {
            icon.into()
        };
        let title = format!("Show {name}");
        let item = Choice::new(&title, glyph).alias(&format!("{title} Inspector"));
        Some((item, Target::Inspector(tab)))
    })
}

fn layout_commands(cx: &App) -> Vec<Entry> {
    let mut entries = vec![command(NewTab, "New Tab", I::SquarePlus, cx)];
    entries.push(command(CloseTab, "Close Tab", I::SquareX, cx));
    entries.extend([
        command(Close, "Close Split", I::PanelTopClose, cx),
        command(Reopen, "Reopen Closed Pane", I::RotateCcw, cx),
    ]);
    let actions = [
        (PreviousTab, "Previous Tab in Workspace", I::SquareArrowLeft),
        (NextTab, "Next Tab in Workspace", I::SquareArrowRight),
        (PreviousSplit, "Previous Split", I::ArrowLeft),
        (NextSplit, "Next Split", I::ArrowRight),
        (DetachSplit, "Move Split to Tab", I::SquareArrowOutUpRight),
        (Float, "Float Split", I::Copy),
        (Dock, "Return to Workspace", I::PanelLeft),
        (Split(Direction::Left), "Split Left", I::Columns2),
        (Split(Direction::Right), "Split Right", I::Columns2),
        (Split(Direction::Up), "Split Up", I::Rows2),
        (Split(Direction::Down), "Split Down", I::Rows2),
        (
            FocusSplit(Direction::Left),
            "Focus Split Left",
            I::PanelLeft,
        ),
        (
            FocusSplit(Direction::Right),
            "Focus Split Right",
            I::PanelRight,
        ),
        (FocusSplit(Direction::Up), "Focus Split Above", I::PanelTop),
        (
            FocusSplit(Direction::Down),
            "Focus Split Below",
            I::PanelBottom,
        ),
    ];
    entries.extend(
        actions
            .into_iter()
            .map(|(cmd, title, icon)| command(cmd, title, icon, cx)),
    );
    entries
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn navigation_entries_follow_the_visible_mode() {
        let commands = |bots| {
            navigation(bots)
                .map(|(command, _, _)| command)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            commands(false),
            [Back, Forward, Bots, PreviousWorkspace, NextWorkspace]
        );
        assert_eq!(
            commands(true),
            [Back, Forward, Code, PreviousItem, NextItem]
        );
        assert!(!Bots.supported_on_runner());
    }
}
