use super::{Desk, DeskEvent, Destination, Direction, panes::Content, workspace::Tab};
use crate::{
    overlay::Overlay,
    picker::{Item, Pick, Picker},
};
use gpui::{Context, KeyDownEvent, Window, prelude::*};
use gpui_kit_assets::IconName;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Command {
    NewChat,
    NewTab,
    SideChat,
    Terminal,
    Browser,
    File,
    Changes,
    SplitRight,
    SplitDown,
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

const TAB_ACTIONS: &[(Command, &str, IconName)] = &[
    (SideChat, "Side Chat", IconName::MessageSquare),
    (Browser, "Browser", IconName::Globe),
    (Terminal, "Terminal", IconName::SquareTerminal),
    (File, "File", IconName::FileSearch),
    #[cfg(feature = "screen")]
    (Screen, "Screen Sharing", IconName::Monitor),
    #[cfg(feature = "screen")]
    (Simulator, "Simulator", IconName::Smartphone),
    (Changes, "Changes", IconName::FileDiff),
];

const COMMANDS: &[(Command, &str, IconName)] = &[
    (NewChat, "New Chat", IconName::SquarePen),
    (NewTab, "New Tab", IconName::Plus),
    (SplitRight, "Split Right", IconName::Columns2),
    (SplitDown, "Split Down", IconName::Rows2),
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
        let key = &event.keystroke;
        let mods = &key.modifiers;
        let primary = if cfg!(target_os = "macos") {
            mods.platform
        } else {
            mods.control
        };
        if self.overlay.is_some() {
            if key.key == "escape" {
                self.dismiss(window, cx);
                cx.stop_propagation();
                window.prevent_default();
            }
            return;
        }
        if !primary
            || (!cfg!(target_os = "macos")
                && !mods.shift
                && !mods.alt
                && self.current().is_some_and(|p| p.pane_type == "terminal")
                && matches!(
                    key.key.as_str(),
                    "a" | "b" | "d" | "f" | "k" | "n" | "t" | "w" | "[" | "]"
                ))
        {
            return;
        }
        let Some(command) = shortcut(&key.key, mods.shift, mods.alt) else {
            return;
        };
        self.perform(command, window, cx);
        cx.stop_propagation();
        window.prevent_default();
    }

    pub(super) fn perform(
        &mut self,
        command: Command,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.overlay = None;
        match command {
            NewChat => {
                if self.bots_mode {
                    self.switch_mode(false, window, cx);
                }
                self.go(None, window, cx);
            }
            Palette => self.palette(false, None, window, cx),
            NewTab => self.palette(true, None, window, cx),
            SplitRight | SplitDown => {
                let split = if command == SplitRight {
                    Direction::Right
                } else {
                    Direction::Down
                };
                self.palette(true, Some(split), window, cx);
            }
            SideChat | Terminal | Browser | File | Changes => self.tab(command, None, window, cx),
            ToggleSidebar => {
                self.state.sidebar = !self.state.sidebar;
                self.save(cx);
            }
            ToggleInspector => {
                self.state.inspector = !self.state.inspector;
                self.show(false, window, cx);
                self.save(cx);
            }
            Account => self.account(window, cx),
            #[cfg(feature = "screen")]
            Screen | Simulator => self.tab(command, None, window, cx),
            Connect => cx.emit(DeskEvent::OtherServer),
            Refresh => self.refresh(),
            Close => self.close(window, cx),
            Reopen => self.reopen(window, cx),
            Back | Forward => self.history(command == Back, window, cx),
            NextWorkspace | PreviousWorkspace => {
                self.cycle_workspace(command == NextWorkspace, window, cx)
            }
            NextTab | PreviousTab | NextSplit | PreviousSplit | DetachSplit => {
                self.cycle(command, window, cx)
            }
            Archive => {
                if let Some(id) = self.state.selected.clone() {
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
            Find => match self.current().and_then(|p| self.views.get(&p.id)) {
                Some(Content::Chat(_, v)) => v.update(cx, |view, cx| view.find(window, cx)),
                Some(Content::Browser(_, v)) => v.update(cx, |view, cx| view.find(window, cx)),
                _ => {}
            },
        }
        cx.notify();
    }

    fn palette(
        &mut self,
        tabs: bool,
        split: Option<Direction>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if tabs && self.workspace().is_none() {
            self.go(None, window, cx);
            return;
        }
        let mut commands = Vec::new();
        let mut choices = Vec::new();
        let mut destinations = Vec::new();
        let actions = COMMANDS
            .iter()
            .filter(|_| !tabs)
            .chain(TAB_ACTIONS.iter().filter(|_| self.workspace().is_some()));
        for (command, label, glyph) in actions {
            commands.push(*command);
            choices.push(Item::new(*label, "").icon(*glyph));
        }
        if !tabs {
            for workspace in self.nav.workspaces.iter().filter(|w| !w.is_archived) {
                choices.push(
                    Item::new(&workspace.name, &workspace.handle)
                        .icon(IconName::Folder)
                        .terms(&workspace.project_id),
                );
                destinations.push(workspace.id.clone());
            }
        }
        let title = if tabs {
            "Search"
        } else {
            "Search commands and workspaces"
        };
        let picker = cx.new(|cx| Picker::new(title, choices, window, cx));
        cx.subscribe_in(&picker, window, move |this, _, event: &Pick, window, cx| {
            this.dismiss(window, cx);
            if let Pick::Selected(index) = event {
                if let Some(&command) = commands.get(*index) {
                    if tabs {
                        this.tab(command, split, window, cx);
                    } else {
                        this.perform(command, window, cx);
                    }
                } else if let Some(id) = destinations.get(*index - commands.len()) {
                    this.pick_workspace(id, window, cx);
                }
            }
        })
        .detach();
        self.overlay = Some(if tabs {
            Overlay::new(picker, 246., 221.)
        } else {
            Overlay::new(picker, 510., 430.)
        });
    }

    fn tab(
        &mut self,
        command: Command,
        split: Option<Direction>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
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
        self.create(tab, split, window, cx);
    }

    fn history(&mut self, back: bool, window: &mut Window, cx: &mut Context<Self>) {
        let previous = self.destination();
        let (from, to) = if back {
            (&mut self.back, &mut self.forward)
        } else {
            (&mut self.forward, &mut self.back)
        };
        while let Some(next) = from.pop() {
            if self.nav.pane(&next.pane).is_none()
                || self
                    .nav
                    .workspace(&next.workspace)
                    .is_none_or(|w| w.is_archived)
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
        if matches!(command, DetachSplit) {
            layout.detach(&layout.focus.clone());
        } else {
            let step = if matches!(command, PreviousTab | PreviousSplit) {
                -1
            } else {
                1
            };
            layout.cycle(step, matches!(command, PreviousSplit | NextSplit));
        }
        self.show(true, window, cx);
        self.save(cx);
    }

    fn cycle_workspace(&mut self, next: bool, window: &mut Window, cx: &mut Context<Self>) {
        let ids = self
            .nav
            .workspaces
            .iter()
            .filter(|w| !w.is_archived)
            .map(|w| w.id.clone())
            .collect::<Vec<_>>();
        let n = ids.len();
        if n == 0 {
            return;
        }
        let origin = ids
            .iter()
            .position(|id| Some(id) == self.state.selected.as_ref());
        let index = if next {
            origin.map_or(0, |i| (i + 1) % n)
        } else {
            origin.map_or(n - 1, |i| (i + n - 1) % n)
        };
        self.pick_workspace(&ids[index], window, cx);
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

fn shortcut(key: &str, shift: bool, alt: bool) -> Option<Command> {
    Some(match (key, shift, alt) {
        ("n", false, false) => NewChat,
        ("k", false, false) => Palette,
        (",", false, false) => Settings,
        ("t", false, false) => NewTab,
        ("t", true, false) => Reopen,
        ("w", false, false) => Close,
        ("b", false, false) => ToggleSidebar,
        ("b", false, true) => ToggleInspector,
        ("f", false, false) => Find,
        ("a", true, false) => Archive,
        ("d", false, false) => SplitRight,
        ("d", true, false) => SplitDown,
        ("[", false, false) => Back,
        ("]", false, false) => Forward,
        ("[" | "{", true, false) => PreviousTab,
        ("]" | "}", true, false) => NextTab,
        ("[", false, true) => PreviousSplit,
        ("]", false, true) => NextSplit,
        ("up", false, true) => PreviousWorkspace,
        ("down", false, true) => NextWorkspace,
        ("left", false, true) => Bots,
        ("right", false, true) => Code,
        _ => return None,
    })
}
