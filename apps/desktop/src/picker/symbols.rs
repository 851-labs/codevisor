use gpui::{Div, prelude::*, px};
use gpui_kit_assets::IconName as I;

const MENU_FONT_SIZE: u8 = 13;

#[derive(Debug, PartialEq, Eq)]
enum Symbol {
    System(&'static str),
    NewBot,
    Fallback,
}

pub(super) fn render(slot: Div, icon: I, title: &str, size: f32) -> Div {
    match symbol(icon, title) {
        Symbol::System(name) => slot
            .when(icon == I::FolderPlus, |slot| slot.relative().left(px(1.)))
            .child(
                desktop_ui::system_icon(name, icon, size.round() as u8)
                    .points(MENU_FONT_SIZE)
                    .natural_size(),
            ),
        Symbol::NewBot => slot
            .relative()
            .left(px(1.))
            .top(px(1.))
            .child(desktop_icons::new_bot(14.)),
        Symbol::Fallback => slot.child(desktop_ui::icon(icon, size)),
    }
}

fn symbol(icon: I, title: &str) -> Symbol {
    let name = match icon {
        I::Pin => "pin",
        I::PinOff => "pin.slash",
        I::Pencil => "pencil",
        I::Archive => "archivebox",
        I::ArchiveRestore => "arrow.uturn.backward",
        I::SquarePen => "square.and.pencil",
        I::Bot if title == "New Bot…" => return Symbol::NewBot,
        I::FolderPlus => "folder.badge.plus",
        I::Settings => "gearshape",
        I::CircleArrowDown => "arrow.down.circle",
        I::PanelLeft if title == "Focus Split Left" => "rectangle.lefthalf.inset.filled",
        I::PanelLeft if title == "Return to Workspace" => "pip.exit",
        I::PanelRight if title == "Focus Split Right" => "rectangle.righthalf.inset.filled",
        I::PanelLeft => "sidebar.leading",
        I::PanelRight => "sidebar.trailing",
        I::Info => "info.circle",
        I::Monitor => "desktopcomputer",
        I::Images => "photo.on.rectangle",
        I::Link => "link",
        I::Folder => "folder",
        I::Search if title == "Reset Zoom" => "1.magnifyingglass",
        I::Search => "magnifyingglass",
        I::Save => "square.and.arrow.down",
        I::ListOrdered => "text.line.first.and.arrowtriangle.forward",
        I::Globe => "globe",
        I::Hammer => "hammer",
        I::MonitorSmartphone => "laptopcomputer.and.iphone",
        I::RotateCw if title == "Rotate Right" => "rotate.right",
        I::RotateCw => "arrow.clockwise",
        I::RefreshCw if title == "Reload Page Ignoring Cache" => "arrow.clockwise.circle",
        I::RefreshCw => "arrow.clockwise",
        I::ZoomIn => "plus.magnifyingglass",
        I::ZoomOut => "minus.magnifyingglass",
        I::MemoryStick => "memorychip",
        I::SquarePlus => "plus.square.on.square",
        I::SquareX => "xmark.square",
        I::PanelTopClose => "xmark.rectangle",
        I::RotateCcw if title == "Rotate Left" => "rotate.left",
        I::RotateCcw => "arrow.uturn.backward",
        I::SquareArrowLeft => "arrow.left.square",
        I::SquareArrowRight => "arrow.right.square",
        I::ArrowLeft => "rectangle.lefthalf.inset.filled.arrow.left",
        I::ArrowRight => "rectangle.righthalf.inset.filled.arrow.right",
        I::SquareArrowOutUpRight => "arrow.up.right.square",
        I::Copy => "macwindow.on.rectangle",
        I::Columns2 => "rectangle.split.2x1",
        I::Rows2 => "rectangle.split.1x2",
        I::PanelTop => "rectangle.tophalf.inset.filled",
        I::PanelBottom => "rectangle.bottomhalf.inset.filled",
        I::ChevronLeft => "chevron.left",
        I::ChevronRight => "chevron.right",
        I::Bot => "sparkles",
        I::Code => "chevron.left.forwardslash.chevron.right",
        I::ArrowUp => "arrow.up",
        I::ArrowDown => "arrow.down",
        I::Keyboard => "keyboard",
        I::Activity => "gauge.with.dots.needle.50percent",
        I::Grid2x2 => "square.grid.2x2.fill",
        I::Network => "network",
        I::Grid3x3 => "square.grid.3x3.fill",
        I::Tv => "tv",
        I::Camera => "camera.viewfinder",
        _ => return Symbol::Fallback,
    };
    Symbol::System(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_fallbacks_keep_distinct_command_artwork() {
        assert_eq!(symbol(I::Bot, "New Bot…"), Symbol::NewBot);
        for (icon, title, name) in [
            (I::Bot, "Switch to Bots", "sparkles"),
            (I::PanelLeft, "Hide Sidebar", "sidebar.leading"),
            (I::PanelLeft, "Show Sidebar", "sidebar.leading"),
            (I::PanelLeft, "Return to Workspace", "pip.exit"),
            (
                I::PanelLeft,
                "Focus Split Left",
                "rectangle.lefthalf.inset.filled",
            ),
            (I::PanelRight, "Show Inspector", "sidebar.trailing"),
            (I::PanelRight, "Hide Inspector", "sidebar.trailing"),
            (
                I::PanelRight,
                "Focus Split Right",
                "rectangle.righthalf.inset.filled",
            ),
            (I::Search, "Find in File…", "magnifyingglass"),
            (I::Search, "Reset Zoom", "1.magnifyingglass"),
            (
                I::RefreshCw,
                "Reload Page Ignoring Cache",
                "arrow.clockwise.circle",
            ),
            (
                I::RefreshCw,
                "Reload Ghostty Configuration",
                "arrow.clockwise",
            ),
            (I::RotateCw, "Reload Page", "arrow.clockwise"),
            (I::RotateCw, "Rotate Right", "rotate.right"),
            (I::RotateCcw, "Reopen Closed Pane", "arrow.uturn.backward"),
            (I::RotateCcw, "Rotate Left", "rotate.left"),
        ] {
            assert_eq!(symbol(icon, title), Symbol::System(name), "{title}");
        }
    }

    #[cfg(feature = "ui-frames")]
    #[test]
    fn connection_palette_keeps_settings_aliases_and_resolves_filtered_shortcuts() {
        use crate::{
            desk::{Command::*, application_palette},
            picker::{Glyph, Pick, results::Results, shortcuts::Key},
        };
        use desktop_settings::SettingsTab;
        use gpui::{KeyBinding, Keystroke};

        gpui::TestAppContext::single().update(|cx| {
            let shortcuts = ShowSettings(SettingsTab::Shortcuts);
            cx.bind_keys([KeyBinding::new("ctrl-shift-j", shortcuts, None)]);
            for projects in [false, true] {
                let (sections, resolve) = application_palette(projects, None, cx);
                let pick = |index| resolve(&Pick::Selected(index));
                let results = Results::filter(&sections, "");
                let settings = usize::from(projects);
                if projects {
                    assert_eq!(pick(0), Some(NewProject));
                }
                for (index, action, name) in [
                    (settings, Settings, "gearshape"),
                    (
                        settings + 1,
                        ShowSettings(SettingsTab::Updates),
                        "arrow.down.circle",
                    ),
                    (settings + 2, shortcuts, "keyboard"),
                ] {
                    let hit = &results.items[index];
                    let choice = hit.choice(&sections);
                    let Glyph::Symbol(icon) = &choice.glyph else {
                        panic!("Missing symbol for {}", choice.title);
                    };
                    assert_eq!(symbol(*icon, &choice.title), Symbol::System(name));
                    assert_eq!(pick(hit.index), Some(action));
                }

                for query in ["Preferences", "Prefs"] {
                    let filtered = Results::filter(&sections, query);
                    assert_eq!(filtered.selected(0).and_then(pick), Some(Settings));
                }
                let filtered = Results::filter(&sections, "keyboard");
                let stroke = Keystroke::parse("ctrl-shift-j").unwrap();
                let key = Key::resolve(&stroke, filtered.shortcuts(&sections), false);
                assert_eq!(key, Some(Key::Select(settings + 2)));
            }
        });
    }
}
