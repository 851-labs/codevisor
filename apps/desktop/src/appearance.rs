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
    let colors = system_palette(appearance);
    Theme::update(cx, |theme| apply(theme, colors.window));
    cx.set_global(colors.selection(cx.theme()));
    cx.set_global(SidebarInk::new(cx.theme()));
}

pub fn sidebar(cx: &App) -> Hsla {
    cx.theme().sidebar
}

pub fn selected(cx: &App) -> Hsla {
    let theme = cx.theme();
    theme.sidebar.blend(theme.sidebar_accent)
}

pub fn sidebar_detail(cx: &App, active: bool) -> Hsla {
    let theme = cx.theme();
    let bg = if active { selected(cx) } else { sidebar(cx) };
    sidebar_tint(bg, theme.is_dark(), false)
}

pub fn sidebar_heading(cx: &App) -> Hsla {
    sidebar_tint(sidebar(cx), cx.theme().is_dark(), true)
}

fn sidebar_tint(surface: Hsla, dark: bool, heading: bool) -> Hsla {
    let amount = match (dark, heading) {
        (true, _) => 0.30,
        (false, true) => -0.30,
        (false, false) => -0.40,
    };
    let Rgba { r, g, b, .. } = surface.into();
    let shift = |v: f32| (v + amount).clamp(0., 1.);
    Rgba {
        r: shift(r),
        g: shift(g),
        b: shift(b),
        a: 1.,
    }
    .into()
}

pub struct SidebarInk {
    pub secondary: Hsla,
    pub attention: Hsla,
    pub failure: Hsla,
}

impl gpui::Global for SidebarInk {}

impl SidebarInk {
    fn new(theme: &Theme) -> Self {
        Self {
            secondary: sidebar_ink(theme, theme.muted_foreground),
            attention: sidebar_ink(
                theme,
                rgb(if theme.is_dark() { 0xff9f0a } else { 0xff9500 }).into(),
            ),
            failure: sidebar_ink(
                theme,
                rgb(if theme.is_dark() { 0xff453a } else { 0xff3b30 }).into(),
            ),
        }
    }
}

fn sidebar_ink(theme: &Theme, ink: Hsla) -> Hsla {
    let selected = theme.sidebar.blend(theme.sidebar_accent);
    let end = if theme.is_dark() { 1. } else { 0. };
    for step in 0..=24 {
        let adjusted = Hsla {
            l: ink.l + (end - ink.l) * step as f32 / 24.,
            ..ink
        };
        if contrast(adjusted, selected) >= MIN_TEXT_CONTRAST
            && contrast(adjusted, theme.sidebar) >= MIN_TEXT_CONTRAST
        {
            return adjusted;
        }
    }
    theme.foreground
}

fn apply(theme: &mut Theme, window: Option<Hsla>) {
    let dark = theme.is_dark();
    theme.font_size = px(13.);
    theme.overlay = rgba(0x0000002a).into();
    theme.tokens.overlay = theme.overlay.into();
    theme.foreground = rgb(if dark { 0xe5e5e7 } else { 0x272727 }).into();
    theme.muted_foreground = rgb(if dark { 0x9d9da5 } else { 0x66666c }).into();
    theme.border = rgba(if dark { 0xffffff25 } else { 0x0000001c }).into();
    theme.primary = rgb(if dark { 0x0a84ff } else { 0x007aff }).into();
    theme.link = rgb(if dark { 0x409cff } else { 0x0064d2 }).into();
    theme.link_hover = theme.link;
    theme.link_active = theme.link;
    theme.caret = theme.link;
    theme.selection = rgba(if dark { 0x3392ff44 } else { 0x0366d625 }).into();

    form_controls(theme);
    surfaces(theme, window);
    editor(theme);
}

fn form_controls(theme: &mut Theme) {
    let dark = theme.is_dark();
    theme.group_box = rgb(if dark { 0x303030 } else { 0xf5f5f5 }).into();
    theme.switch = rgb(if dark { 0x606063 } else { 0xd4d4d4 }).into();
    theme.switch_thumb = gpui::white();
    theme.tokens.group_box = theme.group_box.into();
    theme.tokens.switch = theme.switch.into();
    theme.tokens.switch_thumb = theme.switch_thumb.into();
}

fn surfaces(theme: &mut Theme, window: Option<Hsla>) {
    let dark = theme.is_dark();
    let tint: Hsla = rgba(0x3d50e714).into();
    let pane_tint = if dark {
        tint
    } else {
        gpui::white().opacity(0.6)
    };
    let sidebar_tint = if dark { tint } else { rgba(0x202d3816).into() };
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
    theme.popover = if dark {
        pane.blend(theme.foreground.opacity(0.075))
    } else {
        gpui::white()
    };
    theme.popover_foreground = theme.foreground;
    theme.sidebar = pane.blend(sidebar_tint);
    theme.sidebar_foreground = theme.foreground;
    theme.sidebar_accent = theme.foreground.opacity(if dark { 0.144 } else { 0.14 });
    theme.sidebar_accent_foreground = theme.foreground;
    theme.sidebar_border = theme.border;
}

#[derive(Clone, Copy, Default)]
struct SystemPalette {
    window: Option<Hsla>,
    focused: Option<Hsla>,
    inactive: Option<Hsla>,
}

impl SystemPalette {
    fn selection(self, theme: &Theme) -> desktop_ui::material::ListSelection {
        let inactive = self
            .inactive
            .filter(|&color| contrast(theme.foreground, color) >= MIN_TEXT_CONTRAST)
            .unwrap_or_else(|| rgb(if theme.is_dark() { 0x464646 } else { 0xdcdcdc }).into());
        desktop_ui::material::ListSelection {
            focused: self.focused.unwrap_or(theme.primary),
            inactive,
        }
    }
}

#[cfg(target_os = "macos")]
fn system_palette(mode: Option<WindowAppearance>) -> SystemPalette {
    use objc2_app_kit::{NSAppearance, NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSColor};
    use std::cell::Cell;

    let read = || SystemPalette {
        window: system_color(&NSColor::windowBackgroundColor()),
        focused: system_color(&NSColor::selectedContentBackgroundColor()),
        inactive: system_color(&NSColor::unemphasizedSelectedContentBackgroundColor()),
    };
    let name = match mode {
        Some(WindowAppearance::Dark) => unsafe { NSAppearanceNameDarkAqua },
        Some(WindowAppearance::Light) => unsafe { NSAppearanceNameAqua },
        _ => return read(),
    };
    let Some(appearance) = NSAppearance::appearanceNamed(name) else {
        return read();
    };
    let colors = Cell::new(None);
    let resolve = block2::StackBlock::new(|| colors.set(Some(read())));
    appearance.performAsCurrentDrawingAppearance(&resolve);
    colors.get().unwrap_or_else(read)
}

#[cfg(target_os = "macos")]
fn system_color(color: &objc2_app_kit::NSColor) -> Option<Hsla> {
    let color = color.colorUsingColorSpace(&objc2_app_kit::NSColorSpace::sRGBColorSpace())?;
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
fn system_palette(_: Option<WindowAppearance>) -> SystemPalette {
    SystemPalette::default()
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
    fn list_selections_use_readable_native_colors_or_the_matching_window_palette() {
        for (mode, inactive, opposite) in [
            (ThemeMode::Light, 0xdcdcdc, 0x464646),
            (ThemeMode::Dark, 0x464646, 0xdcdcdc),
        ] {
            let theme = palette(mode, None);
            let fallback = SystemPalette::default().selection(&theme);
            assert_eq!(fallback.inactive, Hsla::from(rgb(inactive)));
            assert_readable(theme.foreground, fallback.inactive);
            let mut system = SystemPalette {
                focused: Some(rgb(0x123456).into()),
                inactive: Some(rgb(opposite).into()),
                ..Default::default()
            };
            assert_eq!(system.selection(&theme).inactive, fallback.inactive);
            let native = if theme.is_dark() { 0x3e3e3e } else { 0xe1e1e1 };
            system.inactive = Some(rgb(native).into());
            let selection = system.selection(&theme);
            assert_eq!(selection.inactive, Hsla::from(rgb(native)));
            assert_eq!(selection.focused, Hsla::from(rgb(0x123456)));
        }
    }

    #[test]
    fn sidebar_decoration_tracks_the_row_material_in_both_appearances() {
        for (background, dark, heading, target) in [
            (0x23263c, true, true, 0x707388),
            (0x23263c, true, false, 0x707388),
            (0x3f4155, true, false, 0x8b8da1),
            (0xecedee, false, true, 0x9fa0a1),
            (0xecedee, false, false, 0x868788),
            (0xd0d1d2, false, false, 0x6a6b6c),
        ] {
            let actual: Rgba = sidebar_tint(rgb(background).into(), dark, heading).into();
            let expected = rgb(target);
            for (got, want) in [
                (actual.r, expected.r),
                (actual.g, expected.g),
                (actual.b, expected.b),
            ] {
                assert!((got - want).abs() <= 1.1 / 255.);
            }
        }
    }

    #[test]
    fn sidebar_activity_labels_are_readable_on_plain_and_selected_rows() {
        for (mode, native) in [(ThemeMode::Light, 0xf2f2f7), (ThemeMode::Dark, 0x272729)] {
            for window in [None, Some(rgb(native).into())] {
                let theme = palette(mode, window);
                let sidebar = theme.sidebar;
                let colors = SidebarInk::new(&theme);
                for ink in [colors.attention, colors.failure, colors.secondary] {
                    for surface in [
                        sidebar,
                        sidebar.blend(theme.sidebar_accent),
                        sidebar.blend(theme.foreground.opacity(0.06)),
                    ] {
                        let ratio = contrast(ink, surface);
                        assert!(
                            ratio >= MIN_TEXT_CONTRAST,
                            "{ink:?} on {surface:?} has contrast {ratio}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn form_controls_keep_light_thumbs_and_readable_group_labels_in_both_modes() {
        for mode in [ThemeMode::Light, ThemeMode::Dark] {
            let theme = palette(mode, None);
            assert_eq!(theme.tokens.switch_thumb.color, gpui::white());
            assert_eq!(theme.tokens.switch.color, theme.switch);
            assert_eq!(theme.tokens.group_box.color, theme.group_box);
            assert_readable(theme.popover_foreground, theme.popover);
            assert_readable(theme.muted_foreground, theme.popover);
            assert!(contrast(theme.foreground, theme.group_box) >= MIN_TEXT_CONTRAST);
            assert!(contrast(theme.muted_foreground, theme.group_box) >= MIN_TEXT_CONTRAST);
        }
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
    fn default_dark_surfaces_match_the_mac_window_and_its_sidebar() {
        for window in [None, Some(rgb(0x1e1e1e).into())] {
            let theme = palette(ThemeMode::Dark, window);
            let pixels = |color: Hsla| {
                let Rgba { r, g, b, .. } = color.into();
                [r, g, b].map(|component| (component * 255.).round() as u8)
            };
            assert_eq!(pixels(theme.background), [32, 34, 46]);
            assert_eq!(pixels(theme.sidebar), [35, 38, 60]);
            assert_eq!(pixels(theme.popover), [47, 49, 60]);
            assert_eq!(
                pixels(theme.sidebar.blend(theme.sidebar_accent)),
                [63, 65, 85]
            );
            assert_readable(theme.muted_foreground, theme.sidebar);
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
