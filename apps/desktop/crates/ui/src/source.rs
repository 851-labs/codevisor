use gpui::{App, FontFeatures, SharedString};
#[cfg(target_os = "macos")]
use gpui::{Global, font};
use gpui_component::ActiveTheme;
use std::sync::LazyLock;

pub static TABULAR_DIGITS: LazyLock<FontFeatures> =
    LazyLock::new(|| FontFeatures(vec![("tnum".into(), 1)].into()));

#[cfg(target_os = "macos")]
struct SourceFont(Option<SharedString>);

#[cfg(target_os = "macos")]
impl Global for SourceFont {}

#[cfg(target_os = "macos")]
pub fn register(cx: &mut App) {
    if cx.has_global::<SourceFont>() {
        return;
    }
    let system = cx.text_system();
    let family = std::fs::read("/System/Library/Fonts/SFNSMono.ttf")
        .ok()
        .and_then(|bytes| system.add_fonts(vec![bytes.into()]).ok())
        .and_then(|()| {
            let mut face = font(".SF NS Mono");
            face.features = TABULAR_DIGITS.clone();
            let id = system.resolve_font(&face);
            system
                .get_font_for_id(id)
                .filter(|resolved| resolved.family == face.family)
        })
        .map(|face| face.family);
    cx.set_global(SourceFont(family));
}

pub fn family(cx: &App) -> SharedString {
    #[cfg(target_os = "macos")]
    if let Some(SourceFont(Some(family))) = cx.try_global::<SourceFont>() {
        return family.clone();
    }
    cx.theme().mono_font_family.clone()
}
