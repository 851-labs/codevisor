use std::borrow::Cow;
use unicode_width::UnicodeWidthStr;

use alacritty_terminal::{
    index::{Column, Line, Point as CellPoint},
    term::cell::{Cell, Flags},
    vte::ansi::{Color, CursorShape, NamedColor},
};
use gpui::{
    App, Bounds, Font, FontFallbacks, Global, Hsla, Pixels, Point, StrikethroughStyle, TextAlign,
    TextRun, TextSystem, UnderlineStyle, Window, fill, font, outline, point, px, size,
};
use gpui_component::ActiveTheme;

use crate::{
    colors::{Palette, Theme},
    ime::Composition,
    protocol::Size,
    screen::{Snapshot, Viewport},
};

pub(super) const FONT_SIZE: f32 = 13.0 * 0.9;
const BACKGROUND_OPACITY: f32 = 0.01;

#[derive(Clone)]
pub(super) struct TerminalFont {
    pub face: Font,
    pub metrics: gpui::Size<Pixels>,
}
impl Global for TerminalFont {}

impl TerminalFont {
    pub fn configured(&self, families: &[String], system: &TextSystem) -> Self {
        let face = self.configured_face(families, |candidate| {
            let id = system.resolve_font(candidate);
            system
                .get_font_for_id(id)
                .is_some_and(|resolved| resolved.family == candidate.family)
        });
        face.map_or_else(|| self.clone(), |face| Self::measure(face, system))
    }

    fn configured_face(
        &self,
        families: &[String],
        available: impl Fn(&Font) -> bool,
    ) -> Option<Font> {
        let mut names = families.iter();
        let mut face = names
            .by_ref()
            .map(|name| font(name.clone()))
            .find(available)?;
        let symbols = self
            .face
            .fallbacks
            .iter()
            .flat_map(FontFallbacks::fallback_list);
        let mut fallbacks = Vec::new();
        for family in names
            .map(String::as_str)
            .chain([self.face.family.as_str()])
            .chain(symbols.map(String::as_str))
        {
            if family != face.family.as_str() && !fallbacks.iter().any(|name| name == family) {
                fallbacks.push(family.to_owned());
            }
        }
        face.fallbacks = Some(FontFallbacks::from_fonts(fallbacks));
        Some(face)
    }

    fn measure(face: Font, system: &TextSystem) -> Self {
        let id = system.resolve_font(&face);
        let advance = system
            .advance(id, px(FONT_SIZE), 'M')
            .map_or(px(7.), |s| s.width);
        let height =
            system.ascent(id, px(FONT_SIZE)).abs() + system.descent(id, px(FONT_SIZE)).abs();
        Self {
            face,
            metrics: size(advance, height),
        }
    }
}

pub(super) fn register_fonts(cx: &mut App) {
    if cx.has_global::<TerminalFont>() {
        return;
    }
    macro_rules! bundled {
        ($name:literal) => {
            Cow::Borrowed(
                include_bytes!(concat!(
                    "../../../../ios/Codevisor/Resources/Fonts/",
                    $name,
                    ".ttf"
                ))
                .as_slice(),
            )
        };
    }
    let registered = cx.text_system().add_fonts(vec![
        bundled!("JetBrainsMono-Regular"),
        bundled!("JetBrainsMono-Bold"),
        bundled!("JetBrainsMono-Italic"),
        bundled!("JetBrainsMono-BoldItalic"),
        bundled!("SymbolsNerdFontMono-Regular"),
    ]);
    let mut face = if registered.is_ok() {
        font("JetBrains Mono")
    } else {
        font(cx.theme().mono_font_family.clone())
    };
    face.fallbacks = Some(FontFallbacks::from_fonts(vec![
        "Symbols Nerd Font Mono".into(),
    ]));
    cx.set_global(TerminalFont::measure(face, cx.text_system()));
}

#[derive(Clone, Copy, Default)]
pub(super) struct Geometry {
    pub bounds: Bounds<Pixels>,
    pub width: Pixels,
    pub height: Pixels,
    pub font_size: Pixels,
}

impl Geometry {
    pub fn fit(
        bounds: Bounds<Pixels>,
        metrics: gpui::Size<Pixels>,
        font_size: f32,
        scale: f32,
    ) -> Self {
        let snapped = |px: Pixels| (px * (font_size / FONT_SIZE) * scale).round() / scale;
        Self {
            bounds: bounds.inset(px(2.)),
            width: snapped(metrics.width).max(px(1.)),
            height: snapped(metrics.height).max(px(1.)),
            font_size: px(font_size),
        }
    }

    pub fn viewport(self, theme: Theme) -> Option<Viewport> {
        let cols = (self.bounds.size.width / self.width).floor() as usize;
        let rows = (self.bounds.size.height / self.height).floor() as usize;
        if cols < 2 || rows == 0 {
            return None;
        }
        Some(Viewport {
            size: Size { cols, rows },
            cell_width: f32::from(self.width.round()) as u16,
            cell_height: f32::from(self.height.round()) as u16,
            theme,
        })
    }

    pub fn rect(self, col: usize, row: usize, width: usize) -> Bounds<Pixels> {
        let origin = self.bounds.origin + point(self.width * col as f32, self.height * row as f32);
        Bounds::new(origin, size(self.width * width as f32, self.height))
    }

    pub fn cursor(self, screen: &Snapshot) -> Point<usize> {
        let p = screen.cursor.point;
        point(p.column.0, p.line.0.max(0) as usize + screen.offset)
    }
}

pub(super) struct Grid<'a> {
    pub screen: &'a Snapshot,
    pub geometry: Geometry,
    pub cursor: CursorShape,
    pub ime: &'a Composition,
    pub hover: Option<std::ops::Range<usize>>,
}

impl Grid<'_> {
    pub fn paint(&self, bounds: Bounds<Pixels>, face: &Font, window: &mut Window, cx: &mut App) {
        let palette = Palette::new(Theme::current(cx), &self.screen.colors);
        window.paint_quad(fill(
            bounds,
            palette.background().opacity(BACKGROUND_OPACITY),
        ));
        for (row, cells) in self
            .screen
            .cells
            .chunks_exact(self.screen.size.cols)
            .enumerate()
        {
            let mut col = 0;
            while col < cells.len() {
                let cell = &cells[col];
                let style = self.style(cell, row, col, &palette);
                let wide = cell.flags.contains(Flags::WIDE_CHAR);
                let mut end = (col + if wide { 2 } else { 1 }).min(cells.len());
                if !wide && !cell.flags.contains(Flags::WIDE_CHAR_SPACER) {
                    while end < cells.len()
                        && !cells[end]
                            .flags
                            .intersects(Flags::WIDE_CHAR | Flags::WIDE_CHAR_SPACER)
                        && self.style(&cells[end], row, end, &palette) == style
                    {
                        end += 1;
                    }
                }
                let rect = self.geometry.rect(col, row, end - col);
                if style.background != palette.background() {
                    window.paint_quad(fill(rect, style.background));
                }
                if !style.flags.contains(Flags::HIDDEN) {
                    style.text(&cells[col..end], rect, self.geometry, face, window, cx);
                }
                style.draw_cursor(rect, window);
                col = end;
            }
        }
        self.overlay(&palette, face, window, cx);
    }

    fn style(&self, cell: &Cell, row: usize, col: usize, palette: &Palette) -> Style {
        let at = CellPoint::new(Line(row as i32 - self.screen.offset as i32), Column(col));
        let mut foreground = palette.get(cell.fg);
        let mut background = palette.get(cell.bg);
        if cell.flags.contains(Flags::INVERSE) {
            std::mem::swap(&mut foreground, &mut background);
        }
        if self.screen.selection.is_some_and(|range| {
            range.contains(at)
                || (cell.flags.contains(Flags::WIDE_CHAR)
                    && range.contains(CellPoint::new(at.line, Column(col + 1))))
        }) {
            foreground = self
                .screen
                .settings
                .selection_foreground
                .map_or_else(|| palette.background(), |rgb| palette.get(Color::Spec(rgb)));
            background = self.screen.settings.selection_background.map_or_else(
                || palette.get(Color::Named(NamedColor::Foreground)),
                |rgb| palette.get(Color::Spec(rgb)),
            );
        } else if cell.flags.contains(Flags::DIM) {
            foreground = background.blend(foreground.opacity(0.5));
        }
        let cursor = if at == self.screen.cursor.point {
            self.cursor
        } else {
            CursorShape::Hidden
        };
        let color = if self.screen.colors[NamedColor::Cursor].is_some() {
            palette.get(Color::Named(NamedColor::Cursor))
        } else {
            foreground
        };
        if cursor == CursorShape::Block {
            foreground = background;
            background = color;
        }
        let mut flags = cell.flags
            & (Flags::BOLD_ITALIC | Flags::ALL_UNDERLINES | Flags::STRIKEOUT | Flags::HIDDEN);
        if self
            .hover
            .as_ref()
            .is_some_and(|range| range.contains(&(row * self.screen.size.cols + col)))
        {
            flags.insert(Flags::UNDERLINE);
        }
        Style {
            foreground,
            background,
            cursor,
            cursor_color: color,
            flags,
            underline: cell.underline_color().map(|c| palette.get(c)),
        }
    }

    fn overlay(&self, palette: &Palette, face: &Font, window: &mut Window, cx: &mut App) {
        let composing = !self.ime.text.is_empty();
        let (text, underlined, opacity) = if composing {
            (self.ime.text.replace(['\r', '\n'], " "), true, 1.)
        } else if let Some(prediction) = &self.screen.prediction {
            (prediction.text.clone(), prediction.underlined, 0.7)
        } else {
            return;
        };
        let cursor = self.geometry.cursor(self.screen);
        let area = self.geometry.rect(cursor.x, cursor.y, text.width().max(1));
        let color = palette
            .get(Color::Named(NamedColor::Foreground))
            .opacity(opacity);
        window.paint_quad(fill(area, palette.background()));
        let run = TextRun {
            len: text.len(),
            font: face.clone(),
            color,
            background_color: None,
            strikethrough: None,
            underline: underlined.then_some(UnderlineStyle {
                thickness: px(1.),
                color: Some(color),
                wavy: false,
            }),
        };
        let line =
            window
                .text_system()
                .shape_line(text.into(), self.geometry.font_size, &[run], None);
        let _ = line.paint(
            area.origin,
            area.size.height,
            TextAlign::Left,
            None,
            window,
            cx,
        );
        if !composing {
            return;
        }
        let mut caret = self.geometry.rect(
            cursor.x + self.ime.columns(self.ime.selection.end),
            cursor.y,
            1,
        );
        caret.size.width = px(1.);
        window.paint_quad(fill(caret, color));
    }
}

#[derive(PartialEq)]
struct Style {
    foreground: Hsla,
    background: Hsla,
    cursor: CursorShape,
    cursor_color: Hsla,
    flags: Flags,
    underline: Option<Hsla>,
}

impl Style {
    fn text(
        &self,
        cells: &[Cell],
        rect: Bounds<Pixels>,
        geometry: Geometry,
        face: &Font,
        window: &mut Window,
        cx: &mut App,
    ) {
        self.decorations(rect, window);
        let Some(first) = cells
            .iter()
            .position(|c| c.c != ' ' || c.zerowidth().is_some())
        else {
            return;
        };
        let mut text = String::with_capacity(cells.len() - first);
        for cell in &cells[first..] {
            if cell
                .flags
                .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
            {
                continue;
            }
            text.push(if cell.c.is_control() { ' ' } else { cell.c });
            if let Some(combining) = cell.zerowidth() {
                text.extend(combining);
            }
        }
        text.truncate(text.trim_end_matches(' ').len());
        if text.is_empty() {
            return;
        }
        let mut font = face.clone();
        if self.flags.contains(Flags::BOLD) {
            font = font.bold();
        }
        if self.flags.contains(Flags::ITALIC) {
            font = font.italic();
        }
        let run = TextRun {
            len: text.len(),
            font,
            color: self.foreground,
            background_color: None,
            underline: None,
            strikethrough: None,
        };
        let origin = rect.origin + point(geometry.width * first as f32, px(0.));
        let line = window.text_system().shape_line(
            text.into(),
            geometry.font_size,
            &[run],
            Some(geometry.width),
        );
        let _ = line.paint(origin, rect.size.height, TextAlign::Left, None, window, cx);
    }

    fn decorations(&self, rect: Bounds<Pixels>, window: &mut Window) {
        if self.flags.contains(Flags::STRIKEOUT) {
            window.paint_strikethrough(
                point(rect.left(), rect.center().y),
                rect.size.width,
                &StrikethroughStyle {
                    color: Some(self.foreground),
                    thickness: px(1.),
                },
            );
        }
        if !self.flags.intersects(Flags::ALL_UNDERLINES) {
            return;
        }
        let style = UnderlineStyle {
            color: Some(self.underline.unwrap_or(self.foreground)),
            thickness: px(1.),
            wavy: self.flags.contains(Flags::UNDERCURL),
        };
        let y = rect.bottom() - px(2.);
        let dash = if self.flags.contains(Flags::DOTTED_UNDERLINE) {
            px(1.)
        } else if self.flags.contains(Flags::DASHED_UNDERLINE) {
            px(4.)
        } else {
            rect.size.width
        };
        let mut x = rect.left();
        while x < rect.right() {
            window.paint_underline(point(x, y), dash.min(rect.right() - x), &style);
            x += dash + px(2.);
        }
        if self.flags.contains(Flags::DOUBLE_UNDERLINE) {
            window.paint_underline(point(rect.left(), y - px(2.)), rect.size.width, &style);
        }
    }

    fn draw_cursor(&self, mut rect: Bounds<Pixels>, window: &mut Window) {
        match self.cursor {
            CursorShape::Beam => rect.size.width = px(1.5),
            CursorShape::Underline => {
                rect.origin.y = rect.bottom() - px(2.);
                rect.size.height = px(2.);
            }
            CursorShape::HollowBlock => {
                window.paint_quad(outline(rect, self.cursor_color, Default::default()));
                return;
            }
            CursorShape::Block | CursorShape::Hidden => return,
        }
        window.paint_quad(fill(rect, self.cursor_color));
    }
}

#[cfg(test)]
mod tests;
