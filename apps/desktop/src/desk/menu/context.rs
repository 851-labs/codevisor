use super::{
    App,
    Command::{self, *},
    Item, Menu,
};
use crate::{
    desk::{Content, Desk, panels::Side},
    layout::Tree,
};
use desktop_browser::BrowserCommand as Page;
use desktop_core::navigation::Navigation;
use desktop_inspector::Document;
use gpui::{Div, Global, Window, div, prelude::*, px};
use gpui_component::{ActiveTheme, GlobalState, menu::AppMenuBar};

#[derive(Default, PartialEq)]
pub(super) enum Pane {
    #[default]
    Other,
    Chat,
    File {
        text: bool,
        save: bool,
        find: bool,
    },
    Browser(Vec<Page>),
    Terminal,
    #[cfg(feature = "screen")]
    Simulator(Vec<desktop_screen::SimulatorCommandItem>),
}

#[derive(Default, PartialEq)]
pub(super) enum Surface {
    #[default]
    Inactive,
    Shell {
        available: bool,
    },
    Desk,
    Secondary,
}

#[derive(Default, PartialEq)]
pub(super) struct Layout {
    pub tabs: usize,
    pub floating: bool,
    pub can_float: bool,
    pub split: bool,
    pub can_reopen: bool,
    pub protected_pane: bool,
    pub protected_tab: bool,
    pub split_horizontal: bool,
    pub split_vertical: bool,
}

impl Layout {
    fn protect_runner_chats(&mut self, layout: &crate::layout::Layout, nav: &Navigation) {
        let Some(active) = layout.active() else {
            return;
        };
        for pane in nav.panes.iter().filter(|pane| pane.session_id().is_some()) {
            if pane.id == layout.focus {
                self.protected_pane = true;
                self.protected_tab = true;
                self.can_float = false;
                return;
            }
            if active.contains(&pane.id) {
                self.protected_tab = true;
            }
        }
    }
}

#[derive(Default, PartialEq)]
pub(crate) struct State {
    pub(super) surface: Surface,
    pub(super) pane: Pane,
    pub(super) layout: Option<Layout>,
    pub(super) archived_tabs: Option<usize>,
    pub(super) runner: bool,
    pub(super) bots: bool,
    pub(super) sidebar: bool,
    pub(super) inspector: bool,
    pub(super) debug: bool,
    pub(super) back: bool,
    pub(super) forward: bool,
}

fn unavailable(can_execute: impl Fn(Page) -> bool) -> Vec<Page> {
    super::BROWSER
        .iter()
        .map(|(_, _, action)| *action)
        .chain([Page::Find, Page::Next, Page::Previous])
        .filter(|action| !can_execute(*action))
        .collect()
}

impl Desk {
    pub(in crate::desk) fn menu_state(&self, cx: &App) -> State {
        if self.modal_open() || !self.visible {
            return State::default();
        }
        let runner = self.client.is_runner();
        let layout = self.layout().filter(|_| !self.archived()).map(|layout| {
            let primary = self.main_pane();
            let is_main = primary.is_some_and(|p| p.id == layout.focus);
            let size = (!self.showing_bot_page())
                .then(|| self.pane_size(&layout.focus))
                .flatten();
            let mut state = Layout {
                protected_pane: is_main
                    && self.presented_agent().is_none()
                    && (layout.tabs.len() > 1
                        || matches!(layout.active(), Some(Tree::Split { .. }))),
                protected_tab: layout.tabs.len() > 1
                    && primary
                        .is_some_and(|p| layout.active().is_some_and(|tree| tree.contains(&p.id))),
                split_horizontal: size
                    .is_some_and(|size| crate::layout::Direction::Right.can_split(size)),
                split_vertical: size
                    .is_some_and(|size| crate::layout::Direction::Down.can_split(size)),
                tabs: layout.tabs.len(),
                floating: layout.is_floating(&layout.focus),
                can_float: !is_main && layout.can_float(&layout.focus),
                split: matches!(layout.docked().as_deref(), Some(Tree::Split { .. })),
                can_reopen: self.closed_index().is_some(),
            };
            if runner {
                state.protect_runner_chats(layout, &self.nav);
            }
            state
        });
        let pane = if self.archived_chat.is_some() {
            Pane::Chat
        } else if self.archived() {
            Pane::Other
        } else {
            match self.current().and_then(|pane| self.views.get(&pane.id)) {
                Some(Content::Chat(..) | Content::Subagent(..)) => Pane::Chat,
                Some(Content::Terminal(..)) => Pane::Terminal,
                Some(Content::File(_, view)) => {
                    let file = view.read(cx);
                    Pane::File {
                        find: file.can_find(cx),
                        text: file.can_dispatch_document(Document::GoToLine, cx),
                        save: file.can_dispatch_document(Document::Save, cx),
                    }
                }
                Some(Content::Browser(pane, view))
                    if !runner && pane.provider_id == "codevisor" =>
                {
                    Pane::Browser(unavailable(|cmd| view.read(cx).can_execute(cmd)))
                }
                #[cfg(feature = "screen")]
                Some(Content::Screen(kind, view)) if !runner && kind == "simulator" => {
                    Pane::Simulator(view.read(cx).simulator_commands())
                }
                _ => Pane::Other,
            }
        };
        State {
            surface: Surface::Desk,
            pane,
            layout,
            archived_tabs: self
                .archived()
                .then(|| self.layout().map_or(0, |layout| layout.tabs.len())),
            runner,
            bots: self.bots.is_some(),
            debug: self.debug_visible,
            sidebar: self.panels.visible(Side::Sidebar, &self.state),
            inspector: self.panels.visible(Side::Inspector, &self.state),
            back: self.history_index(true, cx).is_some(),
            forward: self.history_index(false, cx).is_some(),
        }
    }
}

impl State {
    pub(crate) fn debug_title(&self) -> &'static str {
        if self.debug {
            "Hide Debug Overlay"
        } else {
            "Show Debug Overlay"
        }
    }

    pub(crate) fn shell_window(available: bool, debug: bool) -> Self {
        Self {
            surface: Surface::Shell { available },
            debug,
            ..Self::default()
        }
    }

    pub(crate) fn settings_window() -> Self {
        Self {
            surface: Surface::Secondary,
            ..Self::default()
        }
    }

    pub(crate) fn browser_window(can_execute: impl Fn(Page) -> bool) -> Self {
        Self {
            surface: Surface::Secondary,
            pane: Pane::Browser(unavailable(can_execute)),
            ..Self::default()
        }
    }

    #[cfg(feature = "screen")]
    pub(in crate::desk) fn desktop_window() -> Self {
        Self {
            surface: Surface::Secondary,
            ..Self::default()
        }
    }

    pub(in crate::desk) fn transcript_window() -> Self {
        Self {
            surface: Surface::Secondary,
            pane: Pane::Chat,
            ..Self::default()
        }
    }

    pub(in crate::desk) fn key_context(&self) -> &'static str {
        match (&self.pane, self.runner) {
            (Pane::Chat, true) => "Desktop Runner ChatSearch",
            (Pane::Chat, false) => "Desktop ChatSearch",
            (Pane::File { text: true, .. }, true) => "Desktop Runner ActiveFile",
            (Pane::File { text: true, .. }, false) => "Desktop ActiveFile",
            (_, true) => "Desktop Runner",
            (_, false) => "Desktop",
        }
    }

    pub(in crate::desk) fn allows(&self, action: Command) -> bool {
        if let Surface::Shell { available } = self.surface {
            return matches!(action, Settings | ShowSettings(_) | Account | Close)
                || available && matches!(action, Palette | ToggleDebug);
        }
        if self.surface == Surface::Inactive {
            return false;
        }
        if self.surface == Surface::Secondary {
            return matches!(action, Close | Settings | Account | ShowSettings(_))
                || matches!(self.pane, Pane::Browser(_) | Pane::Chat) && action == Find
                || self.pane == Pane::Chat && matches!(action, FindPrevious | FindNext);
        }
        if self.runner && !action.supported_on_runner() {
            return false;
        }
        if self.bots && action.tab_only() {
            return false;
        }
        if self.archived_tabs.is_some() && action.requires_active_workspace() {
            return false;
        }
        let layout = self.layout.as_ref();
        let tabs = self
            .archived_tabs
            .or_else(|| layout.map(|layout| layout.tabs))
            .unwrap_or(0);
        match action {
            Find => matches!(
                self.pane,
                Pane::Chat | Pane::File { find: true, .. } | Pane::Browser(_)
            ),
            FindNext | FindPrevious => self.pane == Pane::Chat,
            ReloadTerminalConfig => self.pane == Pane::Terminal,
            SelectTab(index) => index < tabs,
            NextTab | PreviousTab => tabs > 1,
            NextSplit | PreviousSplit | FocusSplit(_) => {
                layout.is_some_and(|l| l.split && !l.floating)
            }
            DetachSplit => layout.is_some_and(|l| l.split && !l.floating && !l.protected_pane),
            Close => layout.is_none_or(|l| !l.protected_pane),
            CloseTab => layout.is_some_and(|l| !l.floating && !l.protected_tab),
            Split(direction) => layout.is_some_and(|l| {
                !l.floating
                    && if direction.horizontal() {
                        l.split_horizontal
                    } else {
                        l.split_vertical
                    }
            }),
            Reopen => layout.is_some_and(|l| l.can_reopen),
            Dock => layout.is_some_and(|l| l.floating && !(self.runner && l.protected_pane)),
            Float => layout.is_some_and(|l| l.can_float),
            ToggleInspector | Archive | NewTab => layout.is_some(),
            Back => self.back,
            Forward => self.forward,
            _ => true,
        }
    }

    pub(super) fn item(&self, label: &str, action: Command) -> Item {
        Item::action(label.to_owned(), action).disabled(!self.allows(action))
    }

    pub(crate) fn render(self, window: &mut Window, cx: &mut App) -> Option<Div> {
        if cfg!(target_os = "macos") {
            if (window.is_window_active() || cx.active_window().is_none())
                && cx.try_global::<State>() != Some(&self)
            {
                cx.set_menus(self.menus());
                cx.set_global(self);
            }
            return None;
        }
        let host = window.use_keyed_state("desktop-menu-bar", cx, |_, cx| Bar {
            state: None,
            view: AppMenuBar::new(cx),
        });
        if host.read(cx).state.as_ref() != Some(&self) {
            let menus = self.menus().into_iter().map(Menu::owned).collect();
            GlobalState::global_mut(cx).set_app_menus(menus);
            host.update(cx, |bar, cx| {
                bar.state = Some(self);
                bar.view.update(cx, |menu, cx| menu.reload(cx));
            });
        }
        Some(
            div()
                .w_full()
                .h(px(28.))
                .flex_none()
                .bg(cx.theme().background)
                .child(host.read(cx).view.clone()),
        )
    }
}

impl Global for State {}

struct Bar {
    state: Option<State>,
    view: gpui::Entity<AppMenuBar>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::Direction;
    use gpui::Action;

    fn available(items: &[Item], action: &dyn Action) -> bool {
        items.iter().any(|item| match item {
            Item::Action {
                action: candidate,
                disabled: false,
                ..
            } => action.partial_eq(candidate.as_ref()),
            Item::Submenu(menu) if !menu.disabled => available(&menu.items, action),
            _ => false,
        })
    }

    fn offers(state: &State, action: &dyn Action) -> bool {
        state
            .menus()
            .iter()
            .any(|menu| available(&menu.items, action))
    }

    #[test]
    fn runner_chat_tabs_stay_fixed_while_their_local_splits_can_close_or_move() {
        let mut nav = Navigation::default();
        for (id, provider, kind, resource) in [
            ("main", "codevisor", "chat", "session"),
            ("chat", "codevisor", "chat", "session"),
            ("terminal", "codevisor", "terminal", "terminal"),
            ("agent", "desktop-local", "subagent", "tool"),
        ] {
            nav.panes.push(serde_json::from_value(serde_json::json!({
                "id":id, "workspaceId":"ws", "providerId":provider, "paneType":kind,
                "title":id, "resourceKind":resource, "resourceId":id, "revision":1, "createdAt":""
            })).unwrap());
        }
        let menu = |tabs: &crate::layout::Layout| {
            let mut layout = Layout {
                tabs: tabs.tabs.len(),
                split: matches!(tabs.active(), Some(Tree::Split { .. })),
                can_float: tabs.can_float(&tabs.focus),
                split_horizontal: true,
                ..Layout::default()
            };
            layout.protect_runner_chats(tabs, &nav);
            State {
                surface: Surface::Desk,
                runner: true,
                layout: Some(layout),
                ..State::default()
            }
        };
        let mut tabs = crate::layout::Layout::default();
        tabs.reconcile(["main"]);
        let chat = menu(&tabs);
        assert!(!offers(&chat, &Close));
        assert!(!offers(&chat, &CloseTab));
        assert!(offers(&chat, &Split(Direction::Right)));
        assert!(offers(&chat, &NewChat));
        assert!(offers(&chat, &NewTab));
        assert!(offers(&chat, &Connect));
        assert!(offers(&chat, &Settings));
        assert!(offers(&chat, &ToggleInspector));
        assert!(offers(&chat, &Archive));
        for action in [NewProject, NewBot] {
            assert!(!offers(&chat, &action));
        }

        tabs.reconcile(["main", "chat", "terminal", "agent"]);
        tabs.group("terminal", "chat", Direction::Right);
        let tool = menu(&tabs);
        assert!(offers(&tool, &Close));
        assert!(offers(&tool, &DetachSplit));
        assert!(offers(&tool, &Float));
        assert!(!offers(&tool, &CloseTab));

        tabs.select("chat");
        let chat = menu(&tabs);
        assert!(offers(&chat, &NextSplit));
        for action in [Close, CloseTab, DetachSplit, Float] {
            assert!(!offers(&chat, &action));
        }
        tabs.group("terminal", "agent", Direction::Right);
        assert!(offers(&menu(&tabs), &CloseTab));
    }

    #[test]
    fn the_connection_screen_exposes_the_palette_and_overlay_without_workspace_actions() {
        let state = State::shell_window(true, false);
        assert_eq!(state.debug_title(), "Show Debug Overlay");
        assert_eq!(
            State::shell_window(true, true).debug_title(),
            "Hide Debug Overlay"
        );
        for action in [Palette, ToggleDebug] {
            assert!(offers(&state, &action));
            assert!(!offers(&State::shell_window(false, false), &action));
            assert!(!offers(&State::default(), &action));
            assert!(!offers(&State::settings_window(), &action));
        }
        for action in [NewChat, NewTab, NewProject, Bots, Archive, ToggleSidebar] {
            assert!(!state.allows(action));
        }
    }

    #[test]
    fn keyboard_shortcuts_are_available_before_connecting_and_in_secondary_windows() {
        let shortcuts = ShowSettings(desktop_settings::SettingsTab::Shortcuts);
        for state in [
            State::shell_window(true, false),
            State::settings_window(),
            State::transcript_window(),
            State::browser_window(|_| false),
            State {
                surface: Surface::Desk,
                runner: true,
                ..State::default()
            },
        ] {
            assert!(offers(&state, &shortcuts));
        }
        assert!(!offers(&State::default(), &shortcuts));
    }

    #[test]
    fn transcript_windows_can_search_without_affecting_the_chat_or_workspace() {
        let state = State::transcript_window();
        assert_eq!(state.key_context(), "Desktop ChatSearch");
        for action in [
            Close,
            Find,
            FindNext,
            FindPrevious,
            Settings,
            Account,
            ShowSettings(desktop_settings::SettingsTab::Updates),
        ] {
            assert!(offers(&state, &action));
        }
        for action in [
            Archive,
            NewTab,
            CloseTab,
            NewChat,
            Split(Direction::Down),
            NextWorkspace,
            ToggleInspector,
        ] {
            assert!(!offers(&state, &action));
        }
        assert!(!offers(&state, &desktop_browser::BrowserCommand::Reload));
    }

    #[test]
    fn detached_browsers_cannot_modify_the_hosts_workspace() {
        use desktop_browser::BrowserCommand;
        let state = State::browser_window(|action| {
            !matches!(action, Page::ZoomIn | Page::ZoomReset | Page::Next)
        });
        assert!(!offers(&state, &Page::ZoomIn));
        assert!(!offers(&state, &Page::ZoomReset));
        assert!(!offers(&state, &Page::Next));
        assert!(offers(&state, &Page::ZoomOut));
        assert!(offers(&state, &BrowserCommand::Reload));
        assert!(offers(&state, &BrowserCommand::Find));
        assert!(offers(&state, &Close));
        assert!(offers(&state, &Settings));
        for action in [
            Archive,
            NewTab,
            CloseTab,
            NewChat,
            Split(Direction::Down),
            NextWorkspace,
        ] {
            assert!(!offers(&state, &action));
        }
    }

    #[test]
    fn bot_and_floating_menus_keep_commands_in_their_own_context() {
        let mut state = State {
            surface: Surface::Desk,
            bots: true,
            pane: Pane::Chat,
            layout: Some(Layout {
                tabs: 2,
                split: true,
                can_reopen: true,
                ..Layout::default()
            }),
            ..State::default()
        };
        assert!(offers(&state, &NextItem));
        assert!(offers(&state, &NextSplit));
        for action in [NewTab, CloseTab, Reopen, SelectTab(0), DetachSplit] {
            assert!(!offers(&state, &action));
        }
        state.bots = false;
        assert!(offers(&state, &SelectTab(1)));
        assert!(!offers(&state, &SelectTab(2)));
        assert!(offers(&state, &CloseTab));
        state.layout.as_mut().unwrap().floating = true;
        assert!(offers(&state, &Dock));
        assert!(!offers(&state, &CloseTab));
        assert!(!offers(&state, &NextSplit));
    }

    #[test]
    fn archives_allow_reading_tabs_without_enabling_workspace_edits() {
        let mut state = State {
            surface: Surface::Desk,
            pane: Pane::Chat,
            archived_tabs: Some(3),
            ..State::default()
        };
        for action in [PreviousTab, NextTab, SelectTab(2), Find, FindNext, Close] {
            assert!(offers(&state, &action));
        }
        for action in [
            SelectTab(3),
            NextSplit,
            CloseTab,
            NewTab,
            Reopen,
            Archive,
            Split(Direction::Right),
            Float,
            ToggleInspector,
        ] {
            assert!(!offers(&state, &action));
        }
        for action in [SideChat, Terminal, Browser, File, Changes, Pin] {
            assert!(!state.allows(action));
        }
        #[cfg(feature = "screen")]
        for action in [Screen, Simulator] {
            assert!(!state.allows(action));
        }
        state.archived_tabs = Some(1);
        state.pane = Pane::Other;
        for action in [PreviousTab, NextTab, SelectTab(1), Find] {
            assert!(!offers(&state, &action));
        }
    }

    #[test]
    fn main_chat_is_protected_but_the_final_window_can_close() {
        let mut state = State {
            surface: Surface::Desk,
            pane: Pane::Chat,
            layout: Some(Layout {
                tabs: 2,
                split: true,
                protected_pane: true,
                protected_tab: true,
                split_horizontal: true,
                ..Layout::default()
            }),
            ..State::default()
        };
        for action in [Close, CloseTab, Float, DetachSplit, Split(Direction::Down)] {
            assert!(!state.allows(action));
        }
        assert!(state.allows(Split(Direction::Right)));
        assert!(state.allows(NextSplit));
        state.layout = Some(Layout {
            tabs: 1,
            ..Layout::default()
        });
        assert!(state.allows(Close));
        assert!(state.allows(CloseTab));
    }

    #[test]
    fn search_and_save_track_the_selected_document() {
        let mut state = State {
            surface: Surface::Desk,
            pane: Pane::Chat,
            ..State::default()
        };
        assert!(offers(&state, &FindNext));
        state.pane = Pane::File {
            text: false,
            save: false,
            find: false,
        };
        assert!(!offers(&state, &Find));
        state.pane = Pane::File {
            text: false,
            save: false,
            find: true,
        };
        assert!(offers(&state, &Find));
        assert!(!offers(&state, &Document::GoToLine));
        state.pane = Pane::File {
            text: true,
            save: false,
            find: true,
        };
        assert!(!offers(&state, &FindNext));
        assert!(offers(&state, &Document::GoToLine));
        assert!(!offers(&state, &Document::Save));
        state.pane = Pane::File {
            text: true,
            save: true,
            find: true,
        };
        assert!(offers(&state, &Document::Save));
        state.pane = Pane::Terminal;
        assert!(!offers(&state, &Document::Save));
        assert!(!offers(&state, &Find));
        assert!(offers(&state, &ReloadTerminalConfig));
    }
}
