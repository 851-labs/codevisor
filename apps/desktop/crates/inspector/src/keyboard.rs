use gpui::{App, Global, KeyBinding};
use gpui_component::input::{Copy, Replace, Search, SelectAll};

pub(crate) const TREE: &str = "InspectorTree";
pub(crate) const FILES_TAB: &str = "InspectorFilesTab";
pub(crate) const TEXT: &str = "InspectorText";
pub use desktop_media::keyboard::{CloseMedia, MEDIA};

#[derive(gpui::Action, Clone, Copy, PartialEq, Eq)]
#[action(namespace = desktop_inspector, no_json)]
pub enum Document {
    Save,
    GoToLine,
    TogglePreview,
    NextMatch,
    PreviousMatch,
}

struct Bindings;
impl Global for Bindings {}

pub fn install(cx: &mut App) {
    if !cx.has_global::<Bindings>() {
        desktop_media::keyboard::install(cx);
        cx.set_global(Bindings);
        cx.bind_keys(bindings(cx.platform_info().is_mac()));
    }
}

pub fn bindings(mac: bool) -> Vec<KeyBinding> {
    let find = if mac { "cmd-f" } else { "ctrl-f" };
    vec![
        KeyBinding::new(find, Search, Some(TEXT)),
        KeyBinding::new(find, Search, Some(TREE)),
        KeyBinding::new(find, Search, Some(FILES_TAB)),
        KeyBinding::new(if mac { "cmd-c" } else { "ctrl-c" }, Copy, Some(TREE)),
        KeyBinding::new(if mac { "cmd-a" } else { "ctrl-a" }, SelectAll, Some(TREE)),
        KeyBinding::new(
            if mac { "cmd-alt-f" } else { "ctrl-h" },
            Replace,
            Some(TEXT),
        ),
        KeyBinding::new(
            "ctrl-g",
            Document::GoToLine,
            Some("InspectorText || ActiveFile"),
        ),
        KeyBinding::new(
            if mac { "cmd-s" } else { "ctrl-s" },
            Document::Save,
            Some("InspectorText || ActiveFile"),
        ),
        KeyBinding::new(
            if mac { "cmd-shift-p" } else { "ctrl-shift-m" },
            Document::TogglePreview,
            Some(TEXT),
        ),
        KeyBinding::new(
            if mac { "cmd-g" } else { "f3" },
            Document::NextMatch,
            Some(TEXT),
        ),
        KeyBinding::new(
            if mac { "cmd-shift-g" } else { "shift-f3" },
            Document::PreviousMatch,
            Some(TEXT),
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{KeyContext, Keymap, Keystroke};
    use gpui_component::input::Escape;

    #[test]
    fn media_close_and_file_find_take_precedence_only_in_their_own_context() {
        for mac in [true, false] {
            let close = if mac { "cmd-w" } else { "ctrl-w" };
            let find = if mac { "cmd-f" } else { "ctrl-f" };
            let mut map = Keymap::new(vec![
                KeyBinding::new(close, Escape, Some("Desktop")),
                KeyBinding::new(find, Escape, Some("Desktop")),
            ]);
            map.add_bindings(desktop_media::keyboard::bindings(mac));
            map.add_bindings(bindings(mac));
            let key = |context: &str, stroke: &'static str| {
                let path = ["Desktop", context].map(|name| KeyContext::parse(name).unwrap());
                map.bindings_for_input(&[Keystroke::parse(stroke).unwrap()], &path)
                    .0
            };
            assert!(key(MEDIA, close)[0].action().partial_eq(&CloseMedia));
            assert!(key(MEDIA, "escape")[0].action().partial_eq(&CloseMedia));
            assert!(key(TEXT, close)[0].action().partial_eq(&Escape));
            assert!(key(TREE, close)[0].action().partial_eq(&Escape));
            assert!(key(MEDIA, find)[0].action().partial_eq(&Escape));
            assert!(key(TEXT, find)[0].action().partial_eq(&Search));
            assert!(key(TREE, find)[0].action().partial_eq(&Search));
            assert!(key(FILES_TAB, find)[0].action().partial_eq(&Search));
            let copy = if mac { "cmd-c" } else { "ctrl-c" };
            let select = if mac { "cmd-a" } else { "ctrl-a" };
            assert!(key(TREE, copy)[0].action().partial_eq(&Copy));
            assert!(key(TREE, select)[0].action().partial_eq(&SelectAll));
            assert!(key(FILES_TAB, copy).is_empty());
            assert!(key(FILES_TAB, select).is_empty());
            assert!(key(TEXT, copy).is_empty());
            assert!(key(MEDIA, select).is_empty());
            for (stroke, command) in [
                (if mac { "cmd-s" } else { "ctrl-s" }, crate::Document::Save),
                ("ctrl-g", crate::Document::GoToLine),
                (if mac { "cmd-g" } else { "f3" }, crate::Document::NextMatch),
                (
                    if mac { "cmd-shift-g" } else { "shift-f3" },
                    crate::Document::PreviousMatch,
                ),
            ] {
                assert!(key(TEXT, stroke)[0].action().partial_eq(&command));
                assert!(key(TREE, stroke).is_empty());
                assert!(key(MEDIA, stroke).is_empty());
            }
            if mac {
                assert!(key(TEXT, "cmd-ctrl-f").is_empty());
            }
        }
    }
}
