mod catalog;
mod destinations;
mod palette;
mod panes;
mod projects;

use super::{Desk, DeskEvent, Destination, Direction, panes::Content, workspace::Tab};
use crate::overlay::Overlay;
use gpui::{Context, KeyDownEvent, Window};
use gpui_kit_assets::IconName;

#[derive(gpui::Action, Debug, Clone, Copy, PartialEq, Eq)]
#[action(namespace = desktop, no_json)]
pub(crate) enum Command {
    NewChat,
    NewBot,
    NewProject,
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
    Float,
    Dock,
    Close,
    CloseTab,
    Reopen,
    Find,
    FindNext,
    FindPrevious,
    ReloadTerminalConfig,
    Back,
    Forward,
    NextTab,
    PreviousTab,
    NextSplit,
    PreviousSplit,
    NextWorkspace,
    PreviousWorkspace,
    ToggleSidebar,
    ToggleDebug,
    ToggleInspector,
    Settings,
    ShowSettings(desktop_settings::SettingsTab),
    Account,
    #[cfg(feature = "screen")]
    Screen,
    #[cfg(feature = "screen")]
    Simulator,
    Connect,
    Palette,
    Archive,
    Pin,
    Bots,
    Code,
}

use Command::*;

impl Command {
    pub(super) fn supported_on_runner(self) -> bool {
        match self {
            NewBot | NewProject | SideChat | Browser | Archive | Bots => false,
            #[cfg(feature = "screen")]
            Screen | Simulator => false,
            _ => true,
        }
    }

    pub(super) fn requires_active_workspace(self) -> bool {
        match self {
            NewTab | CloseTab | SideChat | Terminal | Browser | File | Changes | Split(_)
            | NextSplit | PreviousSplit | FocusSplit(_) | DetachSplit | Float | Dock | Reopen
            | ToggleInspector | Pin | Archive => true,
            #[cfg(feature = "screen")]
            Screen | Simulator => true,
            _ => false,
        }
    }

    pub(super) fn tab_only(self) -> bool {
        matches!(
            self,
            NewTab | CloseTab | Reopen | SelectTab(_) | NextTab | PreviousTab | DetachSplit
        )
    }
}

type TabAction = (Command, &'static str, IconName);

pub(super) fn tab_actions(
    machine: &desktop_core::navigation::Machine,
    remote: bool,
    runner: bool,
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
    TAB_ACTIONS
        .iter()
        .filter(move |(command, _, _)| !runner || command.supported_on_runner())
        .filter(supported)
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

impl Desk {
    pub(super) fn key(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self
            .inspector
            .as_ref()
            .is_some_and(|details| details.lightbox)
        {
            return;
        }
        if self
            .overlay
            .as_ref()
            .and_then(Overlay::palette_picker)
            .is_some()
        {
            return;
        }
        if self.overlay.as_ref().is_some_and(|overlay| {
            overlay.is::<desktop_projects::ProjectPicker>()
                || overlay.is::<desktop_settings::SettingsPane>()
        }) {
            return;
        }
        if event.keystroke.key == "escape"
            && (self.overlay.is_some() || self.panels.drawer.is_some())
        {
            if self.overlay.is_some() {
                self.dismiss_overlay(window, cx);
            } else {
                self.close_drawer(window, cx);
            }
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
        if self.client.is_runner() && !command.supported_on_runner() {
            return;
        }
        if self.bots.is_some() && command.tab_only() {
            return;
        }
        if command != Palette {
            self.overlay = None;
        }
        if matches!(
            command,
            Close | CloseTab | Float | DetachSplit | Dock | Split(_) | Find
        ) && !self.menu_state(cx).allows(command)
        {
            return;
        }
        if self.archived() && command.requires_active_workspace() {
            self.notice = Some("Restore the workspace to use this action.".into());
            cx.notify();
            return;
        }
        match command {
            NewProject => self.new_project(window, cx),
            NewChat => {
                self.configure_mode(false, window, cx);
                self.navigate(None, window, cx);
            }
            NewBot => {
                if self.bots.is_none() || self.restoring_selection() {
                    self.configure_mode(true, window, cx);
                    self.navigate(None, window, cx);
                }
                if let Some(bots) = &self.bots {
                    bots.sidebar
                        .update(cx, |sidebar, cx| sidebar.new_bot(window, cx));
                }
            }
            Palette => self.toggle_command_palette(window, cx),
            NewTab => self.new_tab(None, window, cx),
            Split(direction) => {
                if !self.layout().is_some_and(|l| l.is_floating(&l.focus)) {
                    self.new_tab(Some(direction), window, cx);
                }
            }
            SideChat | Terminal | Browser | File | Changes => self.tab(command, window, cx),
            ToggleDebug => cx.emit(DeskEvent::ToggleDebug),
            ToggleSidebar => self.toggle_panel(super::panels::Side::Sidebar, window, cx),
            ToggleInspector => self.toggle_panel(super::panels::Side::Inspector, window, cx),
            Account => cx.emit(DeskEvent::Account),
            #[cfg(feature = "screen")]
            Screen | Simulator => self.tab(command, window, cx),
            Connect => cx.emit(DeskEvent::OtherServer),
            Close if self.bots.is_some() && self.thread(cx).is_some() => {
                if let Some(chat) = self.thread(cx) {
                    chat.update(cx, |chat, cx| chat.close_bot_thread(window, cx));
                }
            }
            Close
                if self
                    .current()
                    .is_some_and(|pane| self.bot_pages.pane(&pane.id).is_some()) =>
            {
                self.close_agent_page(window, cx);
            }
            Close if self.archived() || self.current().is_none() => {
                cx.emit(DeskEvent::CloseWindow);
                return;
            }
            Close => self.close(window, cx),
            CloseTab => {
                if let Some(layout) = self.layout()
                    && !layout.is_floating(&layout.focus)
                {
                    self.close_tab(&layout.focus.clone(), window, cx);
                }
            }
            Reopen => self.reopen(window, cx),
            Back | Forward => {
                if command == Back
                    && let Some(chat) = self.thread(cx)
                {
                    chat.update(cx, |chat, cx| chat.close_bot_thread(window, cx));
                } else if command != Back || !self.close_agent_page(window, cx) {
                    self.history(command == Back, window, cx);
                }
            }
            NextWorkspace | PreviousWorkspace => {
                self.cycle_workspace(command == NextWorkspace, window, cx)
            }
            NextItem | PreviousItem
                if self.bots.is_some()
                    || self
                        .panels
                        .visible(super::panels::Side::Sidebar, &self.state)
                    || self.workspace().is_none() =>
            {
                self.cycle_workspace(command == NextItem, window, cx)
            }
            NextItem | PreviousItem | NextTab | PreviousTab | NextSplit | PreviousSplit
            | DetachSplit | Float | Dock | SelectTab(_) | FocusSplit(_) => {
                self.cycle(command, window, cx)
            }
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
            ShowSettings(tab) => self.setup_settings(tab, false, window, cx),
            ReloadTerminalConfig => desktop_terminal::reload_ghostty_config(cx),
            Bots | Code => self.switch_mode(command == Bots, window, cx),
            FindNext | FindPrevious => {
                let forward = command == FindNext;
                if let Some(chat) = &self.archived_chat {
                    chat.transcript
                        .update(cx, |view, cx| view.find_next(forward, window, cx));
                } else if let Some(Content::Subagent(_, _, transcript)) =
                    self.current().and_then(|p| self.views.get(&p.id))
                {
                    transcript.update(cx, |view, cx| view.find_next(forward, window, cx));
                } else if let Some(Content::Chat(_, chat)) =
                    self.current().and_then(|p| self.views.get(&p.id))
                {
                    chat.update(cx, |view, cx| view.find_next(forward, window, cx));
                }
            }
            Find if let Some(chat) = &self.archived_chat => {
                chat.transcript.update(cx, |view, cx| view.find(window, cx))
            }
            Find => match self.current().and_then(|p| self.views.get(&p.id)) {
                Some(Content::Chat(_, v)) => v.update(cx, |view, cx| view.find(window, cx)),
                Some(Content::Subagent(_, _, v)) => v.update(cx, |view, cx| view.find(window, cx)),
                Some(Content::File(_, v)) => v.update(cx, |view, cx| view.find(window, cx)),
                Some(Content::Browser(_, v)) => v.update(cx, |view, cx| view.find(window, cx)),
                _ => {}
            },
        }
        cx.notify();
    }

    pub(super) fn tab(&mut self, command: Command, window: &mut Window, cx: &mut Context<Self>) {
        if !tab_actions(
            &self.machine,
            self.client.is_remote(),
            self.client.is_runner(),
        )
        .any(|(action, _, _)| *action == command)
        {
            self.notice = Some("This machine does not support the selected pane.".into());
            cx.notify();
            return;
        }
        let tab = match command {
            Terminal => Tab::terminal(),
            Browser => Tab::browser(None),
            #[cfg(feature = "screen")]
            Screen => Tab::display(false),
            #[cfg(feature = "screen")]
            Simulator => Tab::display(true),
            SideChat => Tab::new("chat", "Side Chat"),
            Changes => Tab::new("review", "Changes"),
            File => {
                let Some(checkout) = self.file_checkout() else {
                    self.notice = Some("This workspace has no file directory.".into());
                    cx.notify();
                    return;
                };
                Tab::file_picker(&checkout.root).checkout(checkout.id.as_deref())
            }
            _ => return,
        };
        self.create(tab, None, window, cx);
    }

    fn cycle(&mut self, command: Command, window: &mut Window, cx: &mut Context<Self>) {
        if self.showing_bot_page() {
            return;
        }
        let Some(id) = &self.state.selected else {
            return;
        };
        let main = self.main_pane().map(|pane| pane.id.clone());
        let Some(layout) = self.state.layouts.get_mut(id) else {
            return;
        };
        match command {
            Float => {
                if !layout.float(&layout.focus.clone()) {
                    return;
                }
            }
            Dock => {
                if !layout.dock(&layout.focus.clone()) {
                    return;
                }
            }
            DetachSplit => {
                if matches!(layout.active(), Some(crate::layout::Tree::Split { .. })) {
                    layout.detach(&layout.focus.clone());
                }
            }
            SelectTab(index) => {
                layout.choose_tab(main.as_deref(), index);
            }
            NextItem | PreviousItem | NextTab | PreviousTab => {
                layout.step_tab(main.as_deref(), matches!(command, NextItem | NextTab));
            }
            FocusSplit(direction) => {
                let destination = layout
                    .docked()
                    .and_then(|tree| tree.adjacent(&layout.focus, direction).map(str::to_owned));
                if let Some(id) = destination {
                    layout.select(&id);
                }
            }
            PreviousSplit | NextSplit => {
                layout.cycle(if command == PreviousSplit { -1 } else { 1 }, true)
            }
            _ => return,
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
        self.step_sidebar(next, window, cx);
    }

    pub(super) fn select_pane(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(pane) = self.nav.pane(id) {
            self.navigate(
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tabless_windows_still_support_split_navigation_and_bot_stepping() {
        for action in [
            NewTab,
            CloseTab,
            Reopen,
            SelectTab(0),
            PreviousTab,
            NextTab,
            DetachSplit,
        ] {
            assert!(action.tab_only());
        }
        for action in [
            NewProject,
            PreviousItem,
            NextItem,
            Split(Direction::Right),
            NextSplit,
            Close,
        ] {
            assert!(!action.tab_only());
        }
    }

    #[cfg(feature = "screen")]
    #[test]
    fn new_tab_respects_the_servers_supported_displays() {
        let visible = |platform: &str, features: &[&str], remote| {
            let machine: desktop_core::navigation::Machine = serde_json::from_value(serde_json::json!({
                "id":"test", "name":"Development", "version":"1", "platform":platform, "features":features
            })).unwrap();
            tab_actions(&machine, remote, false)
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
