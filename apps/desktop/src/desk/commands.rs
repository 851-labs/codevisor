use super::{Desk, DeskEvent, Destination, Direction, panes::Content, workspace::Tab};
use crate::{
    overlay::Overlay,
    picker::{Item, Pick, Picker},
};
use gpui::{Context, KeyDownEvent, Window, prelude::*};
use gpui_kit_assets::IconName;

#[derive(gpui::Action, Debug, Clone, Copy, PartialEq, Eq)]
#[action(namespace = desktop, no_json)]
pub(super) enum Command {
    NewChat,
    NewBot,
    EditBot,
    ForkBot,
    FindBot,
    NewProject,
    NewSection,
    NewTab,
    SideChat,
    Terminal,
    Browser,
    File,
    Changes,
    Split(Direction),
    FocusSplit(Direction),
    SelectTab(usize),
    NextItem,
    PreviousItem,
    DetachSplit,
    Close,
    Reopen,
    Find,
    Back,
    Forward,
    NextTab,
    PreviousTab,
    NextSplit,
    PreviousSplit,
    NextWorkspace,
    PreviousWorkspace,
    ToggleSidebar,
    ToggleInspector,
    Settings,
    Account,
    #[cfg(feature = "screen")]
    Screen,
    #[cfg(feature = "screen")]
    Simulator,
    Connect,
    Refresh,
    Palette,
    Archive,
    Pin,
    Bots,
    Code,
}

use Command::*;

enum PaletteTarget {
    Workspace(String),
    Bot(String),
}

type TabAction = (Command, &'static str, IconName);

pub(super) fn tab_actions(
    machine: &desktop_core::navigation::Machine,
    remote: bool,
) -> impl Iterator<Item = &'static TabAction> {
    #[cfg(feature = "screen")]
    let supported = move |(command, _, _): &&TabAction| match command {
        Screen => remote && (machine.supports("screen-sharing-v1") || machine.platform == "linux"),
        Simulator => machine.supports("simulator-v1"),
        _ => true,
    };
    #[cfg(not(feature = "screen"))]
    let supported = {
        let _ = (machine, remote);
        |_: &&TabAction| true
    };
    TAB_ACTIONS.iter().filter(supported)
}

const TAB_ACTIONS: &[TabAction] = &[
    (SideChat, "Side Chat", IconName::MessageSquare),
    (Browser, "Browser", IconName::Globe),
    (Terminal, "Terminal", IconName::SquareTerminal),
    (File, "File", IconName::FileSearch),
    (Changes, "Changes", IconName::FileDiff),
    #[cfg(feature = "screen")]
    (Screen, "Desktop", IconName::Monitor),
    #[cfg(feature = "screen")]
    (Simulator, "Simulator", IconName::Smartphone),
];

const COMMANDS: &[(Command, &str, IconName)] = &[
    (NewChat, "New Chat", IconName::SquarePen),
    (NewBot, "New Bot…", IconName::Bot),
    (EditBot, "Edit Bot…", IconName::Bot),
    (ForkBot, "Fork Bot…", IconName::GitFork),
    (FindBot, "Go to Bot…", IconName::Search),
    (NewProject, "New Project…", IconName::Folder),
    (NewSection, "New Section…", IconName::FolderPlus),
    (NewTab, "New Tab", IconName::Plus),
    (
        PreviousTab,
        "Previous Tab in Workspace",
        IconName::ArrowLeft,
    ),
    (NextTab, "Next Tab in Workspace", IconName::ArrowRight),
    (Split(Direction::Left), "Split Left", IconName::Columns2),
    (Split(Direction::Right), "Split Right", IconName::Columns2),
    (Split(Direction::Up), "Split Up", IconName::Rows2),
    (Split(Direction::Down), "Split Down", IconName::Rows2),
    (
        FocusSplit(Direction::Left),
        "Focus Split Left",
        IconName::ArrowLeft,
    ),
    (
        FocusSplit(Direction::Right),
        "Focus Split Right",
        IconName::ArrowRight,
    ),
    (
        FocusSplit(Direction::Up),
        "Focus Split Above",
        IconName::ArrowUp,
    ),
    (
        FocusSplit(Direction::Down),
        "Focus Split Below",
        IconName::ArrowDown,
    ),
    (DetachSplit, "Move Split to Tab", IconName::PanelTop),
    (Close, "Close Split", IconName::X),
    (Reopen, "Reopen Closed Pane", IconName::RotateCcw),
    (Find, "Find in Chat…", IconName::Search),
    (Pin, "Pin or Unpin Workspace", IconName::Pin),
    (Archive, "Archive Workspace…", IconName::Archive),
    (ToggleSidebar, "Show/Hide Sidebar", IconName::PanelLeft),
    (ToggleInspector, "Show/Hide Inspector", IconName::PanelRight),
    (Bots, "Switch to Bots", IconName::Bot),
    (Code, "Switch to Code", IconName::Code),
    (Account, "Codevisor Account…", IconName::User),
    (Connect, "Connect to Server…", IconName::Monitor),
    (Refresh, "Refresh Workspaces", IconName::RefreshCw),
    (Settings, "Settings…", IconName::Settings),
];

impl Desk {
    pub(super) fn key(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.overlay.is_some() && event.keystroke.key == "escape" {
            self.dismiss(window, cx);
            cx.stop_propagation();
            window.prevent_default();
        }
    }

    pub(super) fn perform(
        &mut self,
        command: Command,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.overlay = None;
        if self.archived()
            && matches!(
                command,
                NewTab
                    | SideChat
                    | Terminal
                    | Browser
                    | File
                    | Changes
                    | Split(_)
                    | DetachSplit
                    | Reopen
                    | ToggleInspector
                    | Pin
                    | Archive
            )
        {
            self.notice = Some("Restore the workspace to use this action.".into());
            cx.notify();
            return;
        }
        match command {
            NewSection => self.section_prompt(None, None, window, cx),
            NewChat | NewProject => {
                if self.bots.is_some() {
                    self.switch_mode(false, window, cx);
                }
                self.go(None, window, cx);
                if command == NewProject {
                    self.home.update(cx, |home, cx| home.projects(window, cx));
                }
            }
            NewBot | EditBot | ForkBot | FindBot => {
                self.switch_mode(true, window, cx);
                if let Some(bots) = &self.bots {
                    bots.sidebar.update(cx, |sidebar, cx| match command {
                        NewBot => sidebar.new_bot(window, cx),
                        ForkBot => sidebar.fork_selected(window, cx),
                        FindBot => sidebar.focus_search(window, cx),
                        _ => sidebar.edit_selected(window, cx),
                    });
                }
            }
            Palette => self.palette(window, cx),
            NewTab => self.new_tab(None, window, cx),
            Split(direction) => self.new_tab(Some(direction), window, cx),
            SideChat | Terminal | Browser | File | Changes => self.tab(command, window, cx),
            ToggleSidebar => {
                self.state.sidebar = !self.state.sidebar;
                self.save(cx);
            }
            ToggleInspector => {
                self.state.inspector = !self.state.inspector;
                self.show(false, window, cx);
                self.save(cx);
            }
            Account => cx.emit(DeskEvent::Account),
            #[cfg(feature = "screen")]
            Screen | Simulator => self.tab(command, window, cx),
            Connect => cx.emit(DeskEvent::OtherServer),
            Refresh => self.refresh(),
            Close if self.archived() => self.go(None, window, cx),
            Close => self.close(window, cx),
            Reopen => self.reopen(window, cx),
            Back | Forward => self.history(command == Back, window, cx),
            NextWorkspace | PreviousWorkspace => {
                self.cycle_workspace(command == NextWorkspace, window, cx)
            }
            NextItem | PreviousItem if self.state.sidebar || self.workspace().is_none() => {
                self.cycle_workspace(command == NextItem, window, cx)
            }
            NextItem | PreviousItem | NextTab | PreviousTab | NextSplit | PreviousSplit
            | DetachSplit | SelectTab(_) | FocusSplit(_) => self.cycle(command, window, cx),
            Archive => {
                if let Some(bots) = &self.bots {
                    bots.sidebar
                        .update(cx, |sidebar, cx| sidebar.archive_selected(cx));
                } else if let Some(id) = self.state.selected.clone() {
                    self.change_archive(id, true, window, cx);
                }
            }
            Pin => {
                if let Some(id) = self.state.selected.clone() {
                    self.pin(id, cx);
                }
            }
            Settings => self.settings(window, cx),
            Bots | Code => self.switch_mode(command == Bots, window, cx),
            Find if let Some(chat) = &self.archived_chat => {
                chat.transcript.update(cx, |view, cx| view.find(window, cx))
            }
            Find => match self.current().and_then(|p| self.views.get(&p.id)) {
                Some(Content::Chat(_, v)) => v.update(cx, |view, cx| view.find(window, cx)),
                Some(Content::File(_, v)) => v.update(cx, |view, cx| view.find(window, cx)),
                Some(Content::Browser(_, v)) => v.update(cx, |view, cx| view.find(window, cx)),
                _ => {}
            },
        }
        cx.notify();
    }

    fn palette(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let mut commands = Vec::new();
        let mut choices = Vec::new();
        let mut destinations = Vec::new();
        let actions = COMMANDS.iter().chain(
            tab_actions(&self.machine, self.client.is_remote())
                .filter(|_| self.workspace().is_some()),
        );
        for (command, label, glyph) in actions {
            if matches!(command, EditBot | ForkBot)
                && (self.bots.is_none() || self.workspace().is_none())
                || *command == FindBot && self.bots.is_none()
                || *command == NewSection && self.bots.is_some()
                || *command == Pin && self.bots.is_some()
            {
                continue;
            }
            commands.push(*command);
            choices.push(Item::new(*label, "").icon(*glyph));
        }
        if let Some(bots) = &self.bots {
            for bot in bots.sidebar.read(cx).destinations() {
                choices.push(
                    Item::new(bot.name, "Go to Bot")
                        .icon(IconName::Bot)
                        .terms(bot.id),
                );
                destinations.push(PaletteTarget::Bot(bot.session_id.to_owned()));
            }
        }
        for workspace in self.nav.workspaces.iter().filter(|w| !w.is_archived) {
            let bot = self
                .nav
                .project(&workspace.project_id)
                .is_some_and(|p| p.is_bot);
            if bot && self.bots.is_some() {
                continue;
            }
            choices.push(
                Item::new(&workspace.name, &workspace.handle)
                    .icon(if bot { IconName::Bot } else { IconName::Folder })
                    .terms(&workspace.project_id),
            );
            destinations.push(PaletteTarget::Workspace(workspace.id.clone()));
        }
        let title = "Search commands and workspaces";
        let picker = cx.new(|cx| Picker::new(title, choices, window, cx));
        cx.subscribe_in(&picker, window, move |this, _, event: &Pick, window, cx| {
            this.dismiss(window, cx);
            if let Pick::Selected(index) = event {
                if let Some(&command) = commands.get(*index) {
                    this.perform(command, window, cx);
                } else if let Some(target) = destinations.get(*index - commands.len()) {
                    match target {
                        PaletteTarget::Workspace(id) => this.pick_workspace(id, window, cx),
                        PaletteTarget::Bot(id) => this.pick_session(id, window, cx),
                    }
                }
            }
        })
        .detach();
        self.overlay = Some(Overlay::new(picker, 510., 430.));
    }

    pub(super) fn tab(&mut self, command: Command, window: &mut Window, cx: &mut Context<Self>) {
        if !tab_actions(&self.machine, self.client.is_remote())
            .any(|(action, _, _)| *action == command)
        {
            self.notice = Some("This machine does not support the selected pane.".into());
            cx.notify();
            return;
        }
        let mut tab = match command {
            Terminal => Tab::terminal(),
            Browser => Tab::browser(None),
            #[cfg(feature = "screen")]
            Screen => Tab::display(false),
            #[cfg(feature = "screen")]
            Simulator => Tab::display(true),
            SideChat => Tab::new("chat", "Side Chat"),
            Changes => Tab::new("review", "Changes"),
            File => Tab::new("file", "Files"),
            _ => return,
        };
        if matches!(command, File) {
            let Some(ws) = self.workspace() else {
                return;
            };
            let Some(path) = self.nav.directory(ws, self.current()) else {
                return;
            };
            tab = tab.file(path);
        }
        self.create(tab, None, window, cx);
    }

    fn history(&mut self, back: bool, window: &mut Window, cx: &mut Context<Self>) {
        let previous = self.destination();
        let (from, to) = if back {
            (&mut self.back, &mut self.forward)
        } else {
            (&mut self.forward, &mut self.back)
        };
        while let Some(next) = from.pop() {
            if self.nav.pane(&next.pane).is_none() || self.nav.workspace(&next.workspace).is_none()
            {
                continue;
            }
            if let Some(previous) = previous {
                to.push(previous);
            }
            self.navigate(Some(next), window, cx);
            return;
        }
    }

    fn cycle(&mut self, command: Command, window: &mut Window, cx: &mut Context<Self>) {
        let Some(id) = &self.state.selected else {
            return;
        };
        let Some(layout) = self.state.layouts.get_mut(id) else {
            return;
        };
        match command {
            DetachSplit => {
                if matches!(layout.active(), Some(crate::layout::Tree::Split { .. })) {
                    layout.detach(&layout.focus.clone());
                }
            }
            SelectTab(index) => {
                if let Some(tree) = layout.tabs.get(index) {
                    let id = layout.tab_focus(tree).to_owned();
                    layout.select(&id);
                }
            }
            FocusSplit(direction) => {
                if let Some(next) = layout
                    .active()
                    .and_then(|tree| tree.adjacent(&layout.focus, direction))
                {
                    let id = next.to_owned();
                    layout.select(&id);
                }
            }
            _ => {
                let step = if matches!(command, PreviousItem | PreviousTab | PreviousSplit) {
                    -1
                } else {
                    1
                };
                layout.cycle(step, matches!(command, PreviousSplit | NextSplit));
            }
        }
        self.show(true, window, cx);
        self.save(cx);
    }

    fn cycle_workspace(&mut self, next: bool, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(bots) = &self.bots {
            bots.sidebar.update(cx, |sidebar, cx| {
                sidebar.step(if next { 1 } else { -1 }, cx)
            });
            return;
        }
        if let Some(target) = self.sidebar_step(next) {
            self.go(target, window, cx);
        }
    }

    pub(super) fn select_pane(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(pane) = self.nav.pane(id) {
            self.go(
                Some(Destination {
                    workspace: pane.workspace_id.clone(),
                    pane: id.into(),
                }),
                window,
                cx,
            );
        }
    }
}

#[cfg(all(test, feature = "screen"))]
mod tests {
    use super::*;

    #[test]
    fn new_tab_and_command_palette_respect_the_servers_supported_displays() {
        let visible = |platform: &str, features: &[&str], remote| {
            let machine: desktop_core::navigation::Machine = serde_json::from_value(serde_json::json!({
                "id":"test", "name":"Development", "version":"1", "platform":platform, "features":features
            })).unwrap();
            tab_actions(&machine, remote)
                .map(|(action, _, _)| *action)
                .filter(|action| matches!(action, Screen | Simulator))
                .collect::<Vec<_>>()
        };
        let features = &["screen-sharing-v1", "simulator-v1"];
        assert_eq!(visible("darwin", features, false), [Simulator]);
        assert_eq!(visible("darwin", features, true), [Screen, Simulator]);
        assert!(visible("win32", &[], true).is_empty());
        assert!(visible("linux", &[], false).is_empty());
        assert_eq!(visible("linux", &[], true), [Screen]);
    }
}
