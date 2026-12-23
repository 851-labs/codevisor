//! VT controls handled by the host view that Alacritty doesn't expose.
//! Use its streaming parser to avoid confusing fragmented or nested escapes
//! with plain text. Stop at each control to get the exact emulator position.
use alacritty_terminal::vte::{Params, Perform};
use gpui::CursorStyle;

use crate::prompts::Marker;

#[derive(Default)]
pub(super) enum Control {
    #[default]
    None,
    Reset,
    Prompt(Marker),
    Pointer(CursorStyle),
    QueryTheme,
    ReportTheme(bool),
}

impl Perform for Control {
    fn osc_dispatch(&mut self, params: &[&[u8]], _: bool) {
        match params {
            [b"133", action, options @ ..] => {
                if let Some(marker) = Marker::parse(action, options) {
                    *self = Self::Prompt(marker);
                }
            }
            [b"22", name] => {
                if let Some(style) = pointer_style(name) {
                    *self = Self::Pointer(style);
                }
            }
            _ => {}
        }
    }

    fn esc_dispatch(&mut self, intermediates: &[u8], ignore: bool, byte: u8) {
        if !ignore && intermediates.is_empty() && byte == b'c' {
            *self = Self::Reset;
        }
    }

    fn csi_dispatch(&mut self, params: &Params, intermediates: &[u8], ignore: bool, c: char) {
        if ignore {
            return;
        }
        match (c, intermediates) {
            ('J', []) if params.iter().next() == Some(&[3][..]) => {
                *self = Self::Prompt(Marker::Clear)
            }
            ('n', [b'?']) if params.iter().next() == Some(&[996][..]) => *self = Self::QueryTheme,
            ('h' | 'l', [b'?']) if params.iter().any(|p| p == [2031]) => {
                *self = Self::ReportTheme(c == 'h')
            }
            _ => {}
        }
    }

    fn terminated(&self) -> bool {
        !matches!(self, Self::None)
    }
}

fn pointer_style(name: &[u8]) -> Option<CursorStyle> {
    Some(match name {
        b"default" => CursorStyle::Arrow,
        b"text" | b"" => CursorStyle::IBeam,
        b"grab" => CursorStyle::OpenHand,
        b"grabbing" => CursorStyle::ClosedHand,
        b"pointer" => CursorStyle::PointingHand,
        b"w-resize" => CursorStyle::ResizeLeft,
        b"e-resize" => CursorStyle::ResizeRight,
        b"n-resize" => CursorStyle::ResizeUp,
        b"s-resize" => CursorStyle::ResizeDown,
        b"ns-resize" => CursorStyle::ResizeUpDown,
        b"ew-resize" => CursorStyle::ResizeLeftRight,
        b"vertical-text" => CursorStyle::IBeamCursorForVerticalLayout,
        b"context-menu" => CursorStyle::ContextualMenu,
        b"crosshair" => CursorStyle::Crosshair,
        b"not-allowed" => CursorStyle::OperationNotAllowed,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use crate::{
        screen::{Effect, Screen},
        tests::viewport,
    };
    use gpui::CursorStyle;

    #[test]
    fn osc22_restores_pointer_shape_across_frames_and_reset_returns_to_text() {
        let mut screen = Screen::new(viewport());
        screen.write(b"\x1b]22;cross", true, false);
        screen.write(b"hair\x1b\\", true, false);
        assert_eq!(screen.snapshot().pointer, CursorStyle::Crosshair);
        screen.write(b"\x1b]22;unknown\x07", false, false);
        assert_eq!(screen.snapshot().pointer, CursorStyle::Crosshair);
        screen.write(b"\x1b]22;pointer\x07", false, false);
        assert_eq!(screen.snapshot().pointer, CursorStyle::PointingHand);
        screen.write(b"\x1bc", false, false);
        assert_eq!(screen.snapshot().pointer, CursorStyle::IBeam);
    }

    #[test]
    fn theme_reports_are_ordered_with_terminal_queries_and_never_answer_replay() {
        let mut screen = Screen::new(viewport());
        let replies = screen.write(
            b"\x1b[?2031$p\x1b[?2031h\x1b[?996n\x1b[5n\x1b[?2031$p",
            false,
            false,
        );
        let data: Vec<_> = replies
            .into_iter()
            .filter_map(|e| match e {
                Effect::Reply(data) => Some(data),
                _ => None,
            })
            .collect();
        assert_eq!(
            data,
            [
                "\x1b[?2031;2$y",
                "\x1b[?997;1n",
                "\x1b[0n",
                "\x1b[?2031;1$y"
            ]
        );
        assert!(
            screen
                .write(b"\x1b[?2031h\x1b[?996n", true, true)
                .is_empty()
        );
        assert!(screen.resize(viewport()).is_none());
        let mut light = viewport();
        light.theme.dark = false;
        assert_eq!(screen.resize(light).as_deref(), Some("\x1b[?997;2n"));
        screen.write(b"\x1b[?2031l", false, false);
        assert!(screen.resize(viewport()).is_none());
    }
}
