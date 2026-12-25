use super::{
    context::{Pane, State, Surface},
    *,
};
use desktop_browser::BrowserCommand as Page;
use desktop_inspector::Document;
use desktop_settings::SettingsTab;
use gpui_kit_assets::IconName as Icon;

pub(in crate::desk) const BROWSER: &[(&str, Icon, Page)] = &[
    ("Open Location", Icon::Globe, Page::Location),
    ("Developer Tools", Icon::Hammer, Page::DeveloperTools),
    (
        "Toggle Responsive View",
        Icon::MonitorSmartphone,
        Page::Viewport,
    ),
    ("Reload Page", Icon::RotateCw, Page::Reload),
    (
        "Reload Page Ignoring Cache",
        Icon::RefreshCw,
        Page::HardReload,
    ),
    ("Zoom In", Icon::ZoomIn, Page::ZoomIn),
    ("Zoom Out", Icon::ZoomOut, Page::ZoomOut),
    ("Reset Zoom", Icon::Search, Page::ZoomReset),
    (
        "Unload Inactive Browser Tabs",
        Icon::MemoryStick,
        Page::UnloadInactive,
    ),
];

impl State {
    pub(super) fn menus(&self) -> Vec<Menu> {
        let detached = self.surface == Surface::Secondary;
        let mut menus = vec![self.application(), self.file(), self.edit()];
        if !detached {
            menus.push(self.view());
        }
        if let Some(menu) = self.pane_menu() {
            menus.push(menu);
        }
        menus.push(self.window());
        let mut help = vec![self.item("Keyboard Shortcuts…", ShowSettings(SettingsTab::Shortcuts))];
        if !detached {
            help.push(Item::action("Show Setup…", ShowSetup));
        }
        menus.push(Menu::new("Help").items(help));
        menus
    }

    fn application(&self) -> Menu {
        let mut items = vec![];
        if self.surface != Surface::Secondary {
            items.push(Item::action("About Codevisor Rust Alpha", About));
        }
        items.extend([
            self.item("Check for Updates…", ShowSettings(SettingsTab::Updates)),
            Item::separator(),
            self.item("Settings…", Settings),
            self.item("Codevisor Account…", Account),
            Item::separator(),
        ]);
        if cfg!(target_os = "macos") {
            items.extend([
                Item::os_submenu("Services", SystemMenuType::Services),
                Item::separator(),
                Item::action("Hide Codevisor Rust", Hide),
                Item::action("Hide Others", HideOthers),
                Item::action("Show All", ShowAll),
                Item::separator(),
            ]);
        }
        items.push(Item::action("Quit Codevisor Rust", Quit));
        Menu::new("Codevisor Rust").items(items)
    }

    fn file(&self) -> Menu {
        let file = Menu::new("File");
        if self.surface == Surface::Secondary {
            return file.items([self.item("Close", Close)]);
        }
        let mut items = vec![
            self.item("New Chat", NewChat),
            self.item("New Bot…", NewBot),
            self.item("New Project…", NewProject),
            Item::separator(),
        ];
        if !self.bots {
            items.push(self.item("New Tab", NewTab));
        }
        let close = if self.layout.is_some() {
            "Close Split"
        } else {
            "Close"
        };
        items.push(self.item(close, Close));
        if !self.bots {
            items.extend([
                self.item("Close Tab", CloseTab),
                self.item("Reopen Closed Pane", Reopen),
            ]);
        }
        if let Pane::File {
            text: true, save, ..
        } = self.pane
        {
            items.extend([
                Item::separator(),
                Item::action("Save", Document::Save).disabled(!save),
            ]);
        }
        let archive = if self.bots {
            "Archive Bot…"
        } else {
            "Archive Workspace…"
        };
        items.extend([
            Item::separator(),
            self.item(archive, Archive),
            self.item("Connect to Server…", Connect),
        ]);
        file.items(items)
    }

    fn edit(&self) -> Menu {
        let mut items = vec![
            Item::os_action("Undo", input::Undo, OsAction::Undo),
            Item::os_action("Redo", input::Redo, OsAction::Redo),
            Item::separator(),
            Item::os_action("Cut", input::Cut, OsAction::Cut),
            Item::os_action("Copy", input::Copy, OsAction::Copy),
            Item::os_action("Paste", input::Paste, OsAction::Paste),
            Item::os_action("Select All", input::SelectAll, OsAction::SelectAll),
        ];
        match self.pane {
            Pane::Chat => items.extend([
                Item::separator(),
                self.item("Find in Chat…", Find),
                self.item("Find Next", FindNext),
                self.item("Find Previous", FindPrevious),
            ]),
            Pane::File { text, .. } => {
                items.extend([Item::separator(), self.item("Find in File…", Find)]);
                if text {
                    items.push(Item::action("Go to Line…", Document::GoToLine));
                }
            }
            Pane::Browser(ref unavailable) => items.extend([
                Item::separator(),
                Item::action("Find on Page…", Page::Find)
                    .disabled(unavailable.contains(&Page::Find)),
                Item::action("Find Next", Page::Next).disabled(unavailable.contains(&Page::Next)),
                Item::action("Find Previous", Page::Previous)
                    .disabled(unavailable.contains(&Page::Previous)),
            ]),
            _ => {}
        }
        Menu::new("Edit").items(items)
    }

    fn view(&self) -> Menu {
        let sidebar = if self.sidebar {
            "Hide Sidebar"
        } else {
            "Show Sidebar"
        };
        let inspector = if self.inspector {
            "Hide Inspector"
        } else {
            "Show Inspector"
        };
        Menu::new("View").items([
            self.item("Command Palette…", Palette),
            Item::separator(),
            self.item("Switch to Bots", Bots),
            self.item("Switch to Code", Code),
            self.item(sidebar, ToggleSidebar),
            self.item(inspector, ToggleInspector),
            self.item(self.debug_title(), ToggleDebug),
            Item::separator(),
            Item::submenu(Menu::new("Split").items([
                self.item("Split Left", Split(Left)),
                self.item("Split Right", Split(Right)),
                self.item("Split Up", Split(Up)),
                self.item("Split Down", Split(Down)),
            ])),
            Item::submenu(Menu::new("Focus Split").items([
                self.item("Previous Split", PreviousSplit),
                self.item("Next Split", NextSplit),
                Item::separator(),
                self.item("Focus Split Left", FocusSplit(Left)),
                self.item("Focus Split Right", FocusSplit(Right)),
                self.item("Focus Split Above", FocusSplit(Up)),
                self.item("Focus Split Below", FocusSplit(Down)),
            ])),
            self.item("Float Split", Float),
            self.item("Return to Workspace", Dock),
            self.item("Move Split to Tab", DetachSplit),
            Item::separator(),
            Item::action("Toggle Full Screen", FullScreen),
        ])
    }

    fn pane_menu(&self) -> Option<Menu> {
        match &self.pane {
            Pane::Browser(unavailable) => {
                let mut items = Vec::new();
                for &(name, _, command) in BROWSER {
                    if matches!(command, Page::ZoomIn | Page::UnloadInactive) {
                        items.push(Item::separator());
                    }
                    items
                        .push(Item::action(name, command).disabled(unavailable.contains(&command)));
                }
                Some(Menu::new("Browser").items(items))
            }
            Pane::Terminal => Some(
                Menu::new("Terminal")
                    .items([self.item("Reload Ghostty Configuration", ReloadTerminalConfig)]),
            ),
            #[cfg(feature = "screen")]
            Pane::Simulator(commands) if !commands.is_empty() => {
                let mut items = Vec::new();
                for item in commands {
                    if item.separator_before {
                        items.push(Item::separator());
                    }
                    items.push(Item::action(item.title, item.command).disabled(!item.enabled));
                }
                Some(Menu::new("Simulator").items(items))
            }
            _ => None,
        }
    }

    fn window(&self) -> Menu {
        let mut items = vec![
            Item::action("Minimize", Minimize),
            Item::action("Zoom", Zoom),
        ];
        if self.surface != Surface::Secondary {
            let (prev, next) = if self.bots {
                ("Previous Bot", "Next Bot")
            } else {
                ("Previous Sidebar Item", "Next Sidebar Item")
            };
            items.extend([
                Item::separator(),
                self.item("Back", Back),
                self.item("Forward", Forward),
                Item::separator(),
                self.item(prev, PreviousItem),
                self.item(next, NextItem),
            ]);
            if !self.bots {
                items.extend([
                    self.item("Previous Tab in Workspace", PreviousTab),
                    self.item("Next Tab in Workspace", NextTab),
                    Item::submenu(Menu::new("Select Tab").items(
                        (0..9).map(|index| {
                            self.item(&format!("Tab {}", index + 1), SelectTab(index))
                        }),
                    )),
                    self.item("Previous Workspace", PreviousWorkspace),
                    self.item("Next Workspace", NextWorkspace),
                ]);
            }
        }
        if !cfg!(target_os = "macos") {
            items.extend([
                Item::separator(),
                Item::action("Toggle Full Screen", FullScreen),
            ]);
        }
        Menu::new("Window").items(items)
    }
}
