use gpui::{App, FontFeatures, SharedString};
#[cfg(target_os = "macos")]
use gpui::{FontWeight, Global, font, px};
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
    let mut face = font(".AppleSystemUIFontMonospaced");
    face.features = TABULAR_DIGITS.clone();
    let id = system.resolve_font(&face);
    face.weight = FontWeight::BOLD;
    let bold = system.resolve_font(&face);
    let width = system.layout_width(id, px(13.), '0');
    let family = (id != bold
        && width > px(0.)
        && [id, bold].into_iter().all(|id| {
            system
                .get_font_for_id(id)
                .is_some_and(|resolved| resolved.family == face.family)
                && ['0', 'i', 'W']
                    .iter()
                    .all(|&ch| system.layout_width(id, px(13.), ch) == width)
        }))
    .then_some(face.family);
    cx.set_global(SourceFont(family));
}

pub fn family(cx: &App) -> SharedString {
    #[cfg(target_os = "macos")]
    if let Some(SourceFont(Some(family))) = cx.try_global::<SourceFont>() {
        return family.clone();
    }
    cx.theme().mono_font_family.clone()
}
