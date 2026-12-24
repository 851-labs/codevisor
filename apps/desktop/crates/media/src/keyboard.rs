use gpui::{App, Global, KeyBinding};

pub const MEDIA: &str = "InspectorMedia";

gpui::actions!(desktop_media, [CloseMedia]);

struct Bindings;
impl Global for Bindings {}

pub fn install(cx: &mut App) {
    if !cx.has_global::<Bindings>() {
        cx.set_global(Bindings);
        cx.bind_keys(bindings(cx.platform_info().is_mac()));
    }
}

pub fn bindings(mac: bool) -> [KeyBinding; 2] {
    [
        KeyBinding::new("escape", CloseMedia, Some(MEDIA)),
        KeyBinding::new(
            if mac { "cmd-w" } else { "ctrl-w" },
            CloseMedia,
            Some(MEDIA),
        ),
    ]
}
