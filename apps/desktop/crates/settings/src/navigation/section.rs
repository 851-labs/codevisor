use super::{SettingsTab, SettingsTab::*};
use desktop_ui::{row, system_icon};
use gpui::{
    Background, Div, FontWeight, Hsla, black, linear_color_stop, linear_gradient, prelude::*, px,
    rgb, white,
};
use gpui_kit_assets::IconName as Glyph;

const TILE_SIZE: u8 = 20;
const SYMBOL_SIZE: f32 = TILE_SIZE as f32 * 0.55;

pub(super) struct Section {
    pub title: &'static str,
    symbol: &'static str,
    fallback: Glyph,
    light: u32,
    dark: u32,
    scale: f32,
}

impl SettingsTab {
    pub(super) fn section(self) -> Section {
        match self {
            Account => section(
                "Account",
                "person.crop.circle.fill",
                Glyph::CircleUser,
                0x007aff,
                0x0a84ff,
            )
            .enlarged(),
            Machines => section(
                "Machines",
                "desktopcomputer",
                Glyph::Monitor,
                0x5856d6,
                0x5e5ce6,
            ),
            Projects => section("Projects", "folder.fill", Glyph::Folder, 0x32ade6, 0x64d2ff),
            Sandboxes => section(
                "Sandboxes",
                "shippingbox.fill",
                Glyph::Package,
                0xff9500,
                0xff9f0a,
            ),
            General => section(
                "General",
                "gearshape.fill",
                Glyph::Settings,
                0x8e8e93,
                0x8e8e93,
            )
            .enlarged(),
            Updates => section(
                "Updates",
                "arrow.down.circle.fill",
                Glyph::CircleArrowDown,
                0x34c759,
                0x30d158,
            )
            .enlarged(),
            Notifications => section(
                "Notifications",
                "bell.badge.fill",
                Glyph::BellDot,
                0xff3b30,
                0xff453a,
            ),
            Shortcuts => section(
                "Shortcuts",
                "keyboard.fill",
                Glyph::Keyboard,
                0x8e8e93,
                0x8e8e93,
            ),
            Harnesses => section("Harnesses", "brain.fill", Glyph::Brain, 0xff2d55, 0xff375f),
            Plugins => section(
                "Plugins",
                "puzzlepiece.fill",
                Glyph::Puzzle,
                0xaf52de,
                0xbf5af2,
            ),
            Skills => section(
                "Skills",
                "book.closed.fill",
                Glyph::Book,
                0xa2845e,
                0xac8e68,
            ),
            Voice => section("Voice", "waveform", Glyph::AudioLines, 0x30b0c7, 0x40c8e0),
            Developer => section(
                "Developer",
                "hammer.fill",
                Glyph::Hammer,
                0x525252,
                0x525252,
            ),
        }
    }
}

impl Section {
    pub(super) fn tile(&self, dark: bool) -> Div {
        let size = px(TILE_SIZE.into());
        let tint = if dark { self.dark } else { self.light };
        let side = if cfg!(target_os = "macos") {
            TILE_SIZE
        } else {
            13
        };
        let icon = system_icon(self.symbol, self.fallback, side)
            .points(SYMBOL_SIZE * self.scale)
            .natural_size()
            .weight(FontWeight::SEMIBOLD)
            .color(white());

        row()
            .size(size)
            .flex_none()
            .justify_center()
            .rounded(size * 0.26)
            .bg(gradient(rgb(tint).into()))
            .child(icon)
    }

    fn enlarged(mut self) -> Self {
        self.scale = 1.15;
        self
    }
}

fn section(
    title: &'static str,
    symbol: &'static str,
    fallback: Glyph,
    light: u32,
    dark: u32,
) -> Section {
    Section {
        title,
        symbol,
        fallback,
        light,
        dark,
        scale: 1.,
    }
}

fn gradient(tint: Hsla) -> Background {
    linear_gradient(
        180.,
        linear_color_stop(tint.blend(white().opacity(0.18)), 0.),
        linear_color_stop(tint.blend(black().opacity(0.08)), 1.),
    )
}
