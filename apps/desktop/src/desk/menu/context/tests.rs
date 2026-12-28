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
        nav.panes.push(
            serde_json::from_value(serde_json::json!({
                "id":id, "workspaceId":"ws", "providerId":provider, "paneType":kind,
                "title":id, "resourceKind":resource, "resourceId":id, "revision":1, "createdAt":""
            }))
            .unwrap(),
        );
    }
    let menu = |tabs: &crate::layout::Layout| {
        let mut layout = Layout {
            tabs: tabs.tabs.len(),
            split: matches!(tabs.active(), Some(Tree::Split { .. })),
            can_float: tabs.can_float(&tabs.focus),
            can_split: true,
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
fn the_connection_screen_can_open_a_project_only_with_a_ready_local_host() {
    for (available, projects) in [(true, true), (false, true), (true, false)] {
        let state = State::shell_window(available, false, projects);
        assert_eq!(state.allows(NewProject), available && projects);
        assert_eq!(offers(&state, &NewProject), available && projects);
        assert!(!state.allows(NewChat));
        assert!(!state.allows(NewBot));
    }
    let picker = State::project_picker();
    assert!(offers(&picker, &Close));
    for action in [NewProject, Settings, Account, Palette, NewChat, ToggleDebug] {
        assert!(!offers(&picker, &action));
    }
}

#[test]
fn the_connection_screen_exposes_the_palette_and_overlay_without_workspace_actions() {
    let state = State::shell_window(true, false, false);
    assert_eq!(state.debug_title(), "Show Debug Overlay");
    assert_eq!(
        State::shell_window(true, true, false).debug_title(),
        "Hide Debug Overlay"
    );
    for action in [Palette, ToggleDebug] {
        assert!(offers(&state, &action));
        assert!(!offers(&State::shell_window(false, false, false), &action));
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
        State::shell_window(true, false, false),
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
    for action in [CloseTab, NextSplit, PreviousSplit] {
        assert!(offers(&state, &action), "{action:?}");
    }
    for action in [
        Split(Direction::Right),
        FocusSplit(Direction::Left),
        DetachSplit,
    ] {
        assert!(!state.allows(action), "{action:?}");
    }
    state.layout.as_mut().unwrap().protected_tab = true;
    assert!(!offers(&state, &CloseTab));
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
            can_split: true,
            ..Layout::default()
        }),
        ..State::default()
    };
    for action in [Close, CloseTab, Float, DetachSplit] {
        assert!(!state.allows(action));
    }
    assert!(state.allows(Split(Direction::Down)));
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

#[test]
fn toolbar_commands_require_their_workspace_and_respect_runner_ownership() {
    let mut state = State {
        surface: Surface::Desk,
        ..Default::default()
    };
    for action in [ToggleSidebar, Bots, Code] {
        assert!(state.allows(action));
    }
    assert!(!state.allows(ToggleInspector));
    state.layout = Some(Layout::default());
    assert!(state.allows(ToggleInspector));
    state.runner = true;
    assert!(!state.allows(Bots));
    assert!(state.allows(Code));
    for action in [ToggleSidebar, ToggleInspector, Bots, Code] {
        assert!(!State::project_picker().allows(action));
        assert!(!State::default().allows(action));
    }
}
