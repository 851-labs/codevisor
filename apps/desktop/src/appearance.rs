use gpui::{App, Hsla, px, rgb, rgba};
use gpui_component::{ActiveTheme, Theme, ThemeMode};

pub fn set(mode: &str, cx: &mut App) {
    match mode {
        "dark" => Theme::change(ThemeMode::Dark, None, cx),
        "light" => Theme::change(ThemeMode::Light, None, cx),
        _ => Theme::sync_system_appearance(None, cx),
    }
    Theme::update(cx, |theme| {
        theme.font_size = px(13.);
        let dark = theme.is_dark();
        theme.background = rgb(if dark { 0x1e1e1e } else { 0xffffff }).into();
        theme.foreground = rgb(if dark { 0xe5e5e7 } else { 0x262626 }).into();
        theme.muted_foreground = rgb(if dark { 0x98989d } else { 0x797979 }).into();
        theme.border = rgba(if dark { 0xffffff25 } else { 0x0000001c }).into();
        theme.primary = rgb(if dark { 0x0a84ff } else { 0x007aff }).into();
    });
}

pub fn sidebar(cx: &App) -> Hsla {
    rgb(if cx.theme().is_dark() {
        0x29292b
    } else {
        0xebeced
    })
    .into()
}

pub fn selected(cx: &App) -> Hsla {
    rgba(if cx.theme().is_dark() {
        0xffffff24
    } else {
        0x0000001b
    })
    .into()
}
