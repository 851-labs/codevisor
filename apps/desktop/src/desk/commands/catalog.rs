use super::{
    Command::*,
    Desk, Direction,
    destinations::workspace_title,
    palette::{Catalog, Entry, Target, command},
};
use crate::{
    desk::{menu::State, panels::Side, sidebar::WorkspacePin},
    picker::{Choice, Glyph},
};
use desktop_inspector::InspectorTab;
use desktop_settings::SettingsTab;
use gpui::{App, Window};
use gpui_kit_assets::IconName as I;

type CommandSection<'a> = (&'a str, Vec<Entry>);

struct InspectorCommands {
    visible: bool,
    harness: Option<String>,
}

impl Desk {
    pub(super) fn palette_catalog(
        &self,
        window: &mut Window,
        state: &State,
        cx: &mut App,
    ) -> Catalog {
        let mut catalog = Catalog::new(self.client.is_runner());
        let workspace = self.workspace().filter(|ws| !ws.is_archived);
        let active = workspace.filter(|_| self.bots.is_none()).map(|ws| {
            let pin = WorkspacePin::active(self, ws, cx);
            (workspace_title(ws), workspace_commands(&ws.id, pin, cx))
        });
        let sidebar = self.panels.visible(Side::Sidebar, &self.state);
        let inspector = workspace.map(|_| self.inspector_commands(cx));
        for (title, entries) in opening_sections(active, sidebar, inspector, cx) {
            catalog.section(title, entries);
        }

        if self.bots.is_none()
            && let Some(ws) = self.workspace().filter(|ws| ws.is_archived)
            && let Some(edit) = self.restore_target(&ws.id, cx)
        {
            catalog.section(
                workspace_title(ws),
                [(
                    Choice::new("Restore Workspace", I::ArchiveRestore),
                    Target::Restore(Box::new(edit)),
                )],
            );
        }
        self.pane_commands(&mut catalog, window, cx);
        catalog.section("Chat", self.rename_chat_command(cx));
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
        self.palette_destinations(&mut catalog, cx);
        catalog
    }

    pub(super) fn workspace_results(&self, catalog: &mut Catalog, state: &State, cx: &App) {
        self.workspace_destinations(catalog, cx);
        catalog.section(
            "Navigation",
            navigation(self.bots.is_some())
                .filter(|(action, _, _)| state.allows(*action))
                .map(|(action, title, icon)| command(action, title, icon, cx)),
        );
        let (shortcuts, target) = keyboard_shortcuts(cx);
        catalog.section("Help", [(shortcuts.alias("General"), target)]);

        catalog.developer(
            self.features
                .read(cx)
                .developer_mode()
                .then(|| state.debug_title()),
            cx,
        );
    }

    fn inspector_commands(&self, cx: &App) -> InspectorCommands {
        let owner = self.current().and_then(|pane| self.chat_owner(pane, cx));
        InspectorCommands {
            visible: self.panels.visible(Side::Inspector, &self.state),
            harness: owner.map(|(_, chat)| chat.harness_id),
        }
    }

    fn rename_chat_command(&self, cx: &App) -> Option<Entry> {
        let pane = self
            .current()
            .filter(|pane| self.can_rename_chat(pane, cx))?;
        Some((
            Choice::new("Rename Chat…", I::Pencil),
            Target::RenameChat(pane.id.clone()),
        ))
    }
}

pub(super) fn application(projects: bool, cx: &App) -> impl Iterator<Item = Entry> + use<> {
    shared_commands(projects, cx).chain([keyboard_shortcuts(cx)])
}

fn opening_sections<'a>(
    workspace: Option<CommandSection<'a>>,
    sidebar_visible: bool,
    inspector: Option<InspectorCommands>,
    cx: &App,
) -> impl Iterator<Item = CommandSection<'a>> + use<'a> {
    let mut view = vec![panel_toggle(Side::Sidebar, sidebar_visible, cx)];
    let tabs: Option<CommandSection<'a>> = inspector.map(|panel| {
        view.push(panel_toggle(Side::Inspector, panel.visible, cx));
        (
            "Inspector",
            inspector_tabs(panel.harness.as_deref()).collect(),
        )
    });

    workspace
        .into_iter()
        .chain([("General", general(cx)), ("View", view)])
        .chain(tabs)
}

pub(super) fn panel_toggle(side: Side, visible: bool, cx: &App) -> Entry {
    let (action, alias, icon) = match side {
        Side::Sidebar => (ToggleSidebar, "Toggle Sidebar", I::PanelLeft),
        Side::Inspector => (ToggleInspector, "Toggle Inspector", I::PanelRight),
    };
    let (item, target) = command(action, side.action_title(visible), icon, cx);
    (item.alias(alias), target)
}

pub(super) fn pin_choice(pinned: bool, cx: &App) -> Choice {
    let (title, icon) = if pinned {
        ("Unpin Workspace", I::PinOff)
    } else {
        ("Pin Workspace", I::Pin)
    };
    super::palette::choice(&Pin, title, icon, cx)
}

fn workspace_commands(id: &str, pin: Option<WorkspacePin>, cx: &App) -> Vec<Entry> {
    let mut entries = Vec::new();
    if let Some(pin) = pin {
        entries.push((pin_choice(pin.was_pinned, cx), Target::Pin(pin)));
    }
    entries.push((
        Choice::new("Rename Workspace…", I::Pencil),
        Target::Rename(id.into()),
    ));
    entries.push(command(Archive, "Archive Workspace", I::Archive, cx));
    entries
}

fn general(cx: &App) -> Vec<Entry> {
    [
        command(NewChat, "New Chat", I::SquarePen, cx),
        command(NewBot, "New Bot…", I::Bot, cx),
    ]
    .into_iter()
    .chain(shared_commands(true, cx))
    .collect()
}

fn shared_commands(projects: bool, cx: &App) -> impl Iterator<Item = Entry> + use<> {
    let (settings, target) = command(Settings, "Settings…", I::Settings, cx);
    projects
        .then(|| command(NewProject, "New Project…", I::FolderPlus, cx))
        .into_iter()
        .chain([
            (settings.alias("Preferences").alias("Prefs"), target),
            command(
                ShowSettings(SettingsTab::Updates),
                "Check for Updates…",
                I::CircleArrowDown,
                cx,
            ),
        ])
}

fn keyboard_shortcuts(cx: &App) -> Entry {
    command(
        ShowSettings(SettingsTab::Shortcuts),
        "Keyboard Shortcuts…",
        I::Keyboard,
        cx,
    )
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

    #[cfg(feature = "ui-frames")]
    #[test]
    fn file_palette_opens_with_the_named_workspace_general_view_and_inspector() {
        gpui::TestAppContext::single().update(|cx| {
            let pin = WorkspacePin::sample(false);
            let active = ("Prawn", workspace_commands("ws", Some(pin), cx));
            let inspector = InspectorCommands {
                visible: false,
                harness: None,
            };
            let sections =
                opening_sections(Some(active), true, Some(inspector), cx).collect::<Vec<_>>();
            assert_eq!(
                sections.iter().map(|(title, _)| *title).collect::<Vec<_>>(),
                ["Prawn", "General", "View", "Inspector"]
            );
            let targets = sections
                .into_iter()
                .flat_map(|(_, entries)| entries)
                .map(|(_, target)| target)
                .collect::<Vec<_>>();
            assert!(matches!(
                targets.as_slice(),
                [
                    Target::Pin(WorkspacePin { was_pinned: false, .. }),
                    Target::Rename(id),
                    Target::Command(Archive),
                    Target::Command(NewChat),
                    Target::Command(NewBot),
                    Target::Command(NewProject),
                    Target::Command(Settings),
                    Target::Command(ShowSettings(SettingsTab::Updates)),
                    Target::Command(ToggleSidebar),
                    Target::Command(ToggleInspector),
                    Target::Inspector(InspectorTab::Info),
                    Target::Inspector(InspectorTab::Machine),
                    ..
                ] if id == "ws"
            ));
        });
    }

    #[cfg(feature = "ui-frames")]
    #[test]
    fn without_a_workspace_only_the_sidebar_toggle_remains_in_view() {
        gpui::TestAppContext::single().update(|cx| {
            let mut sections = opening_sections(None, false, None, cx);
            assert_eq!(sections.next().unwrap().0, "General");
            let (title, view) = sections.next().unwrap();
            assert_eq!(title, "View");
            assert!(matches!(
                view.as_slice(),
                [(_, Target::Command(ToggleSidebar))]
            ));
            assert!(sections.next().is_none());
        });
    }

    #[test]
    fn file_inspector_goes_from_info_to_machine_while_chat_keeps_its_harness() {
        use InspectorTab::*;
        let tabs = |harness| {
            inspector_tabs(harness)
                .map(|(_, target)| match target {
                    Target::Inspector(tab) => tab,
                    _ => panic!("Expected an inspector target"),
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(tabs(None), [Info, Machine, Media, Links, Files]);
        assert_eq!(
            tabs(Some("codex")),
            [Info, Harness, Machine, Media, Links, Files]
        );
    }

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
