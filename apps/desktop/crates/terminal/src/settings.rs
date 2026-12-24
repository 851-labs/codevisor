use std::collections::BTreeMap;

use alacritty_terminal::{
    term::{ClipboardType, Config, Osc52, color::Colors},
    vte::ansi::{CursorShape, CursorStyle, Rgb},
};

const PRIMARY: &[ClipboardType] = if cfg!(target_os = "linux") {
    &[ClipboardType::Selection]
} else {
    &[]
};

const MAX_FONT_FAMILIES: usize = 64;
const MAX_FONT_NAME_BYTES: usize = 256;

pub(super) fn entries(contents: &str) -> impl DoubleEndedIterator<Item = (&str, &str)> {
    let contents = contents.strip_prefix('\u{feff}').unwrap_or(contents);
    contents.lines().filter_map(|line| {
        let (key, raw) = line.split_once('=')?;
        Some((key.trim(), unquote(raw.trim())))
    })
}

pub(super) fn unquote(value: &str) -> &str {
    value
        .strip_prefix('"')
        .and_then(|v| v.strip_suffix('"'))
        .unwrap_or(value)
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Settings {
    pub bindings: crate::keyboard::configured::Bindings,
    pub font_families: Vec<String>,
    pub copy_on_select: &'static [ClipboardType],
    pub clear_on_copy: bool,
    pub clear_on_typing: bool,
    pub detect_urls: bool,
    pub osc8_links: bool,
    pub click_to_move: bool,
    pub capture_shift: bool,
    pub mouse_reporting: bool,
    option_as_alt: OptionAsAlt,
    pub selection_foreground: Option<Rgb>,
    pub selection_background: Option<Rgb>,
    pub clipboard_read: bool,
    pub clipboard_write: ClipboardWrite,
    cursor: CursorStyle,
    palette: BTreeMap<usize, Rgb>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ClipboardWrite {
    Allow,
    Ask,
    Deny,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum OptionSide {
    Left,
    Right,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum OptionAsAlt {
    Automatic,
    Both,
    Neither,
    Side(OptionSide),
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            bindings: Default::default(),
            font_families: Vec::new(),
            copy_on_select: PRIMARY,
            clear_on_copy: false,
            clear_on_typing: true,
            detect_urls: true,
            osc8_links: true,
            click_to_move: true,
            capture_shift: false,
            mouse_reporting: true,
            option_as_alt: OptionAsAlt::Automatic,
            selection_foreground: None,
            selection_background: None,
            clipboard_read: true,
            clipboard_write: ClipboardWrite::Allow,
            cursor: CursorStyle {
                blinking: true,
                ..Default::default()
            },
            palette: BTreeMap::new(),
        }
    }
}

impl Settings {
    pub fn parse(contents: &str) -> Self {
        let mut settings = Self::default();
        settings.overlay(contents);
        settings
    }

    pub fn overlay(&mut self, contents: &str) {
        let defaults = Self::default();
        for (key, value) in entries(contents) {
            self.apply(key, value, &defaults);
        }
    }

    pub fn overlay_theme(&mut self, contents: &str) {
        for (key, value) in entries(contents) {
            self.apply_color(key, value);
        }
    }

    fn apply(&mut self, key: &str, value: &str, defaults: &Self) {
        let boolean = |field: &mut bool, default| match value {
            "true" => *field = true,
            "false" => *field = false,
            "" => *field = default,
            _ => {}
        };
        match key {
            "keybind" => self.bindings.apply(value),
            "font-family" if value.is_empty() => self.font_families.clear(),
            "font-family"
                if self.font_families.len() < MAX_FONT_FAMILIES
                    && value.len() <= MAX_FONT_NAME_BYTES
                    && !value.chars().any(char::is_control) =>
            {
                self.font_families.push(value.to_owned())
            }
            "copy-on-select" => {
                self.copy_on_select = match value {
                    "false" | "none" => &[],
                    "primary" => PRIMARY,
                    "true" if cfg!(target_os = "linux") => PRIMARY,
                    "both" if cfg!(target_os = "linux") => {
                        &[ClipboardType::Selection, ClipboardType::Clipboard]
                    }
                    "true" | "clipboard" | "both" => &[ClipboardType::Clipboard],
                    "" => defaults.copy_on_select,
                    _ => return,
                }
            }
            "selection-clear-on-copy" => boolean(&mut self.clear_on_copy, defaults.clear_on_copy),
            "selection-clear-on-typing" => {
                boolean(&mut self.clear_on_typing, defaults.clear_on_typing)
            }
            "link-url" => boolean(&mut self.detect_urls, defaults.detect_urls),
            "link-osc8" => boolean(&mut self.osc8_links, defaults.osc8_links),
            "cursor-click-to-move" => boolean(&mut self.click_to_move, defaults.click_to_move),
            "mouse-reporting" => boolean(&mut self.mouse_reporting, defaults.mouse_reporting),
            "mouse-shift-capture" => {
                self.capture_shift = match value {
                    "true" | "always" => true,
                    "false" | "never" | "" => false,
                    _ => return,
                }
            }
            "macos-option-as-alt" => {
                self.option_as_alt = match value {
                    "true" => OptionAsAlt::Both,
                    "false" => OptionAsAlt::Neither,
                    "left" => OptionAsAlt::Side(OptionSide::Left),
                    "right" => OptionAsAlt::Side(OptionSide::Right),
                    "" => defaults.option_as_alt,
                    _ => return,
                }
            }
            "clipboard-read" => {
                self.clipboard_read = match value {
                    "deny" => false,
                    "ask" | "allow" | "" => true,
                    _ => return,
                }
            }
            "clipboard-write" => {
                self.clipboard_write = match value {
                    "deny" => ClipboardWrite::Deny,
                    "ask" => ClipboardWrite::Ask,
                    "allow" | "" => ClipboardWrite::Allow,
                    _ => return,
                }
            }
            "cursor-style" => {
                self.cursor.shape = match value {
                    "block" | "" => CursorShape::Block,
                    "bar" => CursorShape::Beam,
                    "underline" => CursorShape::Underline,
                    "block_hollow" => CursorShape::HollowBlock,
                    _ => return,
                }
            }
            "cursor-style-blink" => boolean(&mut self.cursor.blinking, defaults.cursor.blinking),
            _ => self.apply_color(key, value),
        }
    }

    fn apply_color(&mut self, key: &str, value: &str) {
        match key {
            "selection-foreground" => set_color(&mut self.selection_foreground, value),
            "selection-background" => set_color(&mut self.selection_background, value),
            "palette" if value.is_empty() => self.palette.clear(),
            "palette" => {
                if let Some((index, color)) = value.split_once('=')
                    && let Ok(index) = index.trim().parse::<u8>()
                    && let Some(rgb) = parse_color(color.trim())
                {
                    self.palette.insert(index.into(), rgb);
                }
            }
            _ => {}
        }
    }

    pub fn option_as_alt(&self, layout: &str, side: impl FnOnce() -> Option<OptionSide>) -> bool {
        match self.option_as_alt {
            OptionAsAlt::Automatic => matches!(
                layout,
                "com.apple.keylayout.US" | "com.apple.keylayout.USInternational"
            ),
            OptionAsAlt::Both => true,
            OptionAsAlt::Neither => false,
            OptionAsAlt::Side(expected) => side() == Some(expected),
        }
    }

    pub fn term_config(&self) -> Config {
        let osc52 = match (
            self.clipboard_read,
            self.clipboard_write != ClipboardWrite::Deny,
        ) {
            (true, true) => Osc52::CopyPaste,
            (true, false) => Osc52::OnlyPaste,
            (false, true) => Osc52::OnlyCopy,
            (false, false) => Osc52::Disabled,
        };
        Config {
            kitty_keyboard: true,
            osc52,
            default_cursor_style: self.cursor,
            ..Config::default()
        }
    }

    pub fn colors(&self, mut colors: Colors) -> Colors {
        for (&index, &color) in &self.palette {
            colors[index].get_or_insert(color);
        }
        colors
    }
}

fn set_color(field: &mut Option<Rgb>, value: &str) {
    if value.is_empty() {
        *field = None;
    } else if let Some(color) = parse_color(value) {
        *field = Some(color);
    }
}

fn parse_color(value: &str) -> Option<Rgb> {
    let hex = value.strip_prefix('#').unwrap_or(value);
    if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let [_, r, g, b] = u32::from_str_radix(hex, 16).ok()?.to_be_bytes();
    Some(Rgb { r, g, b })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        screen::{Effect, Local, Screen},
        tests::viewport,
    };

    #[test]
    fn reloading_preferences_preserves_output_and_reset_keeps_the_latest_cursor_and_palette() {
        let mut screen = Screen::new(viewport());
        screen.write(b"\x1b]2;title\x07kept", false, false);
        let config = Settings::parse(
            "cursor-style = bar\ncursor-style-blink = false\npalette = 1=#123456\npalette = 1=invalid",
        );
        screen.configure(config.into());
        let snapshot = screen.snapshot();
        assert_eq!(snapshot.cells[0].c, 'k');
        assert_eq!(snapshot.cursor.shape, CursorShape::Beam);
        assert!(!snapshot.blink);
        let replies = screen.write(b"\x1b]4;1;?\x07", false, false);
        assert!(
            matches!(&replies[..], [Effect::Reply(text)] if text.contains("rgb:1212/3434/5656"))
        );
        screen.write(b"\x1b]4;1;#aabbcc\x07", false, false);
        assert_eq!(screen.snapshot().colors[1].unwrap().r, 0xaa);
        screen.reset();
        assert_eq!(screen.snapshot().colors[1].unwrap().r, 0x12);
        assert_eq!(screen.snapshot().cursor.shape, CursorShape::Beam);
        screen.configure(Settings::parse("").into());
        assert_eq!(screen.snapshot().cursor.shape, CursorShape::Block);
        assert!(screen.snapshot().colors[1].is_none());
    }

    #[test]
    fn automatic_selection_copy_and_explicit_copy_have_separate_clearing_rules() {
        let mut screen = Screen::new(viewport());
        let settings = Settings::parse(
            "copy-on-select = clipboard\nselection-clear-on-copy = true\nselection-clear-on-typing = false",
        );
        assert_eq!(settings.copy_on_select, &[ClipboardType::Clipboard]);
        screen.configure(settings.into());
        screen.write(b"selected", false, true);
        screen.local(Local::SelectAll);
        assert_eq!(screen.copy(false).as_deref(), Some("selected"));
        screen.local(Local::Follow);
        assert_eq!(screen.copy(true).as_deref(), Some("selected"));
        assert_eq!(screen.selected_text(), None);
    }

    #[test]
    fn copy_on_select_honors_platform_clipboards_aliases_and_reset() {
        use ClipboardType::{Clipboard, Selection};
        let linux = cfg!(target_os = "linux");
        let primary: &[ClipboardType] = if linux { &[Selection] } else { &[] };
        let both: &[ClipboardType] = if linux {
            &[Selection, Clipboard]
        } else {
            &[Clipboard]
        };
        for (value, targets) in [
            ("primary", primary),
            ("true", if linux { primary } else { &[Clipboard] }),
            ("both", both),
            ("none", &[]),
            ("false", &[]),
            ("", primary),
        ] {
            let config =
                Settings::parse(&format!("copy-on-select=clipboard\ncopy-on-select={value}"));
            assert_eq!(config.copy_on_select, targets, "{value}");
        }
    }

    #[test]
    fn option_as_alt_follows_the_active_layout_until_explicitly_configured() {
        let us = "com.apple.keylayout.US";
        let other = "com.apple.keylayout.German";
        let no_side_needed = || -> Option<OptionSide> { panic!("unexpected Option key lookup") };
        let mut settings = Settings::default();
        assert!(settings.option_as_alt(us, no_side_needed));
        assert!(settings.option_as_alt("com.apple.keylayout.USInternational", no_side_needed));
        assert!(!settings.option_as_alt(other, no_side_needed));
        settings.overlay("macos-option-as-alt = true");
        assert!(settings.option_as_alt(other, no_side_needed));
        settings.overlay("macos-option-as-alt = false");
        assert!(!settings.option_as_alt(us, no_side_needed));
        settings.overlay("macos-option-as-alt =");
        assert!(settings.option_as_alt(us, no_side_needed));
    }

    #[test]
    fn denied_osc52_directions_are_filtered_at_the_parser_without_disabling_the_other_direction() {
        let mut screen = Screen::new(viewport());
        let requests = b"\x1b]52;c;YQ==\x07\x1b]52;c;?\x07";
        screen.configure(Settings::parse("clipboard-read = deny\nclipboard-write = ask").into());
        assert!(
            matches!(&screen.write(requests, false, true)[..], [Effect::Clipboard(ClipboardType::Clipboard, text)] if text == "a")
        );
        screen.configure(Settings::parse("clipboard-write=deny").into());
        assert!(matches!(
            &screen.write(requests, false, false)[..],
            [Effect::ClipboardRead(ClipboardType::Clipboard, _)]
        ));
        screen.configure(Settings::parse("clipboard-read=deny\nclipboard-write=deny").into());
        assert!(screen.write(requests, false, false).is_empty());
    }

    #[test]
    fn font_fallbacks_reset_in_order_without_applying_codevisor_overrides_or_includes() {
        let config = Settings::parse(
            "font-family=Old\nfont-family=\nfont-family=\"Mono One\"\nfont-family=Mono Two\n\
             foreground=ff0000\nbackground=00ff00\nbackground-opacity=1\nfont-size=80\n\
             cursor-color=123456\ncursor-text=654321\nkeybind=super+k=ignore\n\
             config-file=ignored\ncommand=ignored\ninitial-command=ignored\nshell-integration=detect",
        );
        assert_eq!(
            config,
            Settings {
                font_families: vec!["Mono One".into(), "Mono Two".into()],
                ..Settings::default()
            }
        );
    }
}
