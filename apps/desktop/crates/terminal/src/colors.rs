use alacritty_terminal::{
    term::color::{COUNT, Colors},
    vte::ansi::{Color, NamedColor, Rgb},
};
use gpui::{App, Hsla, rgb};
use gpui_component::ActiveTheme;

// Codevisor's Ghostty palette (TerminalColors.swift).
const ANSI: [u32; 16] = [
    0x1d1f21, 0xcc6666, 0xb5bd68, 0xf0c674, 0x81a2be, 0xb294bb, 0x8abeb7, 0xc5c8c6, 0x666666,
    0xd54e53, 0xb9ca4a, 0xe7c547, 0x7aa6da, 0xc397d8, 0x70c0b1, 0xeaeaea,
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Theme {
    pub dark: bool,
    pub foreground: Rgb,
    pub background: Rgb,
}

impl Theme {
    pub fn report(self) -> String {
        if self.dark {
            "\x1b[?997;1n"
        } else {
            "\x1b[?997;2n"
        }
        .to_owned()
    }

    pub fn current(cx: &App) -> Self {
        let background = cx.theme().background.to_rgb();
        let dark = cx.theme().is_dark();
        Self {
            dark,
            foreground: from_hex(if dark { 0xffffff } else { 0 }),
            background: Rgb {
                r: (background.r * 255.).round() as u8,
                g: (background.g * 255.).round() as u8,
                b: (background.b * 255.).round() as u8,
            },
        }
    }

    pub fn indexed(self, index: usize, colors: &Colors) -> Rgb {
        if index < COUNT
            && let Some(color) = colors[index]
        {
            return color;
        }
        match index {
            0..=15 => from_hex(ANSI[index]),
            16..=231 => {
                let i = (index - 16) as u8;
                let level = |n| [0, 95, 135, 175, 215, 255][usize::from(n)];
                Rgb {
                    r: level(i / 36),
                    g: level(i / 6 % 6),
                    b: level(i % 6),
                }
            }
            232..=255 => {
                let n = 8 + (index as u8 - 232) * 10;
                Rgb { r: n, g: n, b: n }
            }
            257 => self.background,
            259..=266 => self.indexed(index - 259, colors) * 0.66,
            268 => self.foreground * 0.66,
            _ => self.foreground,
        }
    }
}

fn from_hex(value: u32) -> Rgb {
    let [_, r, g, b] = value.to_be_bytes();
    Rgb { r, g, b }
}

fn hsla(color: Rgb) -> Hsla {
    rgb(u32::from_be_bytes([0, color.r, color.g, color.b])).into()
}

pub(super) struct Palette([Hsla; COUNT]);

impl Palette {
    pub fn new(theme: Theme, colors: &Colors) -> Self {
        Self(std::array::from_fn(|i| hsla(theme.indexed(i, colors))))
    }

    pub fn get(&self, color: Color) -> Hsla {
        match color {
            Color::Spec(value) => hsla(value),
            Color::Named(name) => self.0[name as usize],
            Color::Indexed(index) => self.0[index as usize],
        }
    }

    pub fn background(&self) -> Hsla {
        self.0[NamedColor::Background as usize]
    }
}
