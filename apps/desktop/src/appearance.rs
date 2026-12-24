use gpui::{App, Hsla, Rgba, WindowAppearance, px, rgb, rgba};
use gpui_component::{
    ActiveTheme, Theme,
    highlighter::{FontWeightContent, SyntaxColors},
};
use std::sync::Arc;

pub(crate) const TITLEBAR_HEIGHT: f32 = 52.;
const MIN_TEXT_CONTRAST: f32 = 4.5;

pub fn set(mode: &str, cx: &mut App) {
    let appearance = match mode {
        "dark" => Some(WindowAppearance::Dark),
        "light" => Some(WindowAppearance::Light),
        _ => None,
    };
    cx.set_window_appearance(appearance);
    Theme::change(
        appearance.unwrap_or_else(|| cx.window_appearance()),
        None,
        cx,
    );
    Theme::update(cx, |theme| apply(theme, window_color()));
}

pub fn sidebar(cx: &App) -> Hsla {
    cx.theme().sidebar
}

pub fn selected(cx: &App) -> Hsla {
    cx.theme().sidebar_accent
}

fn apply(theme: &mut Theme, window: Option<Hsla>) {
    let dark = theme.is_dark();
    theme.font_size = px(13.);
    theme.foreground = rgb(if dark { 0xe5e5e7 } else { 0x262626 }).into();
    theme.muted_foreground = rgb(if dark { 0x9d9da5 } else { 0x66666c }).into();
    theme.border = rgba(if dark { 0xffffff25 } else { 0x0000001c }).into();
    theme.primary = rgb(if dark { 0x0a84ff } else { 0x007aff }).into();
    theme.link = rgb(if dark { 0x409cff } else { 0x0064d2 }).into();
    theme.link_hover = theme.link;
    theme.link_active = theme.link;
    theme.caret = theme.foreground;
    theme.selection = rgba(if dark { 0x3392ff44 } else { 0x0366d625 }).into();

    surfaces(theme, window);
    editor(theme);
}

fn surfaces(theme: &mut Theme, window: Option<Hsla>) {
    let dark = theme.is_dark();
    let tint: Hsla = rgba(0x4150da14).into();
    let pane_tint = if dark {
        tint
    } else {
        gpui::white().opacity(0.6)
    };
    let sidebar_tint = if dark { tint } else { rgba(0x20243816).into() };
    let pane = window
        .map(|base| base.blend(pane_tint))
        .filter(|pane| {
            contrast(theme.muted_foreground, pane.blend(sidebar_tint)) >= MIN_TEXT_CONTRAST
        })
        .unwrap_or_else(|| {
            let base: Hsla = rgb(if dark { 0x1e1e1e } else { 0xffffff }).into();
            base.blend(pane_tint)
        });

    theme.background = pane;
    theme.sidebar = pane.blend(sidebar_tint);
    theme.sidebar_foreground = theme.foreground;
    theme.sidebar_accent = theme.foreground.opacity(0.14);
    theme.sidebar_accent_foreground = theme.foreground;
    theme.sidebar_border = theme.border;
}

#[cfg(target_os = "macos")]
fn window_color() -> Option<Hsla> {
    use objc2_app_kit::{NSColor, NSColorSpace};

    let color =
        NSColor::windowBackgroundColor().colorUsingColorSpace(&NSColorSpace::sRGBColorSpace())?;
    Some(
        Rgba {
            r: color.redComponent() as f32,
            g: color.greenComponent() as f32,
            b: color.blueComponent() as f32,
            a: 1.,
        }
        .into(),
    )
}

#[cfg(not(target_os = "macos"))]
fn window_color() -> Option<Hsla> {
    None
}

fn contrast(ink: Hsla, surface: Hsla) -> f32 {
    let a = luminance(surface.blend(ink));
    let b = luminance(surface);
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

fn luminance(color: Hsla) -> f32 {
    let Rgba { r, g, b, .. } = color.into();
    let [r, g, b] = [r, g, b].map(|channel| {
        if channel <= 0.04045 {
            channel / 12.92
        } else {
            ((channel + 0.055) / 1.055).powf(2.4)
        }
    });
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

fn editor(theme: &mut Theme) {
    let dark = theme.is_dark();
    let colors = theme.colors;
    let style = &mut Arc::make_mut(&mut theme.highlight_theme).style;
    style.editor_background = Some(colors.background);
    style.editor_gutter_background = Some(colors.background);
    style.editor_foreground = Some(colors.foreground);
    style.editor_active_line = None;
    style.editor_line_number = Some(colors.muted_foreground);
    style.editor_active_line_number = style.editor_line_number;
    github_syntax(&mut style.syntax, dark, colors.muted_foreground);
}

fn github_syntax(syntax: &mut SyntaxColors, dark: bool, secondary: Hsla) {
    let Some(plain) = syntax.string else {
        return;
    };
    let token = |color| {
        let mut style = plain;
        style.color = Some(color);
        style.font_style = None;
        style.font_weight = None;
        Some(style)
    };
    let tone = |light, night| token(rgb(if dark { night } else { light }).into());
    let blue = tone(0x005cc5, 0x79b8ff);
    let purple = tone(0x6f42c1, 0xb392f0);
    let string = tone(0x032f62, 0x9ecbff);
    let link = tone(0x032f62, 0xdbedff);
    let keyword = tone(0xc73143, 0xf97583);
    let identifier = tone(0x24292e, 0xe1e4e8);

    syntax.title = blue.map(|mut heading| {
        heading.font_weight = Some(FontWeightContent::Bold);
        heading
    });
    syntax.link_text = link;
    syntax.link_uri = link;
    syntax.text_literal = string;
    syntax.text_code_span = string;
    syntax.comment = token(secondary);
    syntax.comment_doc = syntax.comment;
    syntax.keyword = keyword;
    syntax.operator = keyword;
    syntax.preproc = keyword;
    syntax.number = blue;
    syntax.boolean = blue;
    syntax.constant = blue;
    syntax.variable_special = blue;
    syntax.string_escape = blue;
    syntax.string = string;
    syntax.string_special = string;
    syntax.string_regex = link;
    syntax.function = purple;
    syntax.type_ = purple;
    syntax.constructor = purple;
    syntax.attribute = purple;
    syntax.tag = tone(0x1a7634, 0x85e89d);
    syntax.variable = identifier;
    syntax.property = identifier;
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{FontStyle, FontWeight};
    use gpui_component::{ThemeMode, highlighter::HighlightTheme};

    fn palette(mode: ThemeMode, window: Option<Hsla>) -> Theme {
        let mut theme = Theme::default();
        theme.mode = mode;
        theme.highlight_theme = match mode {
            ThemeMode::Dark => HighlightTheme::default_dark(),
            ThemeMode::Light => HighlightTheme::default_light(),
        };
        apply(&mut theme, window);
        theme
    }

    #[test]
    fn markdown_uses_bold_headings_and_upright_links_in_both_appearances() {
        for (mode, heading, link) in [
            (ThemeMode::Dark, 0x79b8ff, 0xdbedff),
            (ThemeMode::Light, 0x005cc5, 0x032f62),
        ] {
            let theme = palette(mode, None);
            let syntax = &theme.highlight_theme.style.syntax;
            let title = syntax.style("title").unwrap();
            assert_eq!(title.color, Some(rgb(heading).into()));
            assert_eq!(title.font_weight, Some(FontWeight::BOLD));
            for name in ["link_uri", "link_text"] {
                let style = syntax.style(name).unwrap();
                assert_eq!(style.color, Some(rgb(link).into()));
                assert_ne!(style.font_style, Some(FontStyle::Italic));
            }
            assert_eq!(
                syntax.style("emphasis").unwrap().font_style,
                Some(FontStyle::Italic)
            );
        }
    }

    #[test]
    fn window_changes_keep_the_gutter_seamless_and_the_editor_readable() {
        for (mode, native, opposite) in [
            (ThemeMode::Dark, 0x28282b, 0xeeeeee),
            (ThemeMode::Light, 0xeeeeee, 0x28282b),
        ] {
            let fallback = palette(mode, None);
            let theme = palette(mode, Some(rgb(native).into()));
            assert_ne!(theme.background, fallback.background);
            for unsuitable in [opposite, 0x777777] {
                assert_eq!(
                    palette(mode, Some(rgb(unsuitable).into())).background,
                    fallback.background
                );
            }

            for theme in [&theme, &fallback] {
                let style = &theme.highlight_theme.style;
                assert_eq!(style.editor_gutter_background, Some(theme.background));
                assert_eq!(style.editor_active_line, None);
                assert_ne!(theme.sidebar, theme.background);
                assert_readable(theme.muted_foreground, theme.sidebar);
                assert_readable(theme.muted_foreground, theme.background);
                assert_readable(theme.foreground, theme.background.blend(theme.selection));
                for name in [
                    "title", "link_uri", "comment", "keyword", "function", "string", "tag",
                ] {
                    assert_readable(
                        style.syntax.style(name).unwrap().color.unwrap(),
                        theme.background,
                    );
                }
            }
        }
    }

    fn assert_readable(ink: Hsla, surface: Hsla) {
        let ratio = contrast(ink, surface);
        assert!(ratio >= 4.5, "{ink:?} on {surface:?} has contrast {ratio}");
    }
}
