use super::DETAILS;
use crate::sidebar::view::{CARD_INSET, CardColors, HEADER_GAP, disclosure_button, divided_rows};
use crate::widgets::label;
use desktop_icons::Symbol;
use desktop_ui::{column, row, system_icon};
use gpui::{prelude::*, *};
use gpui_component::tooltip::Tooltip;
use gpui_kit_assets::IconName as I;

const HEADER: &str = "inspector-details-header";
const CAPTION: u8 = 11;
const HEADER_HEIGHT: Pixels = px(14.);
const BODY_TEXT: u8 = 13;
const LINE_HEIGHT: Pixels = px(16.);
const GLYPH_SLOT: u8 = 20;
const CORNER_RADIUS: Pixels = px(10.);
const PRIMARY_LABEL_ALPHA: f32 = 0.85;

pub(super) fn section() -> Div {
    column().w_full().min_w_0().flex_none().gap(HEADER_GAP)
}

pub(super) fn header(expanded: bool) -> Stateful<Div> {
    let help = if expanded {
        "Collapse Details"
    } else {
        "Expand Details"
    };
    disclosure_button(DETAILS, expanded)
        .group(HEADER)
        .w_full()
        .flex_none()
        .h(HEADER_HEIGHT)
        .pl(CARD_INSET * 2.)
        .pr(px(17.5))
        .gap(px(6.))
        .text_size(px(CAPTION.into()))
        .line_height(HEADER_HEIGHT)
        .font_weight(FontWeight::SEMIBOLD)
        .child(label(DETAILS))
        .child(Chevron { expanded })
        .tooltip(move |window, cx| Tooltip::new(help).build(window, cx))
}

pub(super) fn colors(label: Hsla) -> CardColors {
    CardColors::new(label.opacity(PRIMARY_LABEL_ALPHA))
}

pub(super) fn body(rows: impl IntoIterator<Item = AnyElement>, colors: CardColors) -> Div {
    column()
        .relative()
        .mx(CARD_INSET)
        .min_w_0()
        .flex_none()
        .overflow_hidden()
        .child(background(colors.background))
        .children(divided_rows(rows, colors.divider))
}

pub(super) fn detail_row() -> Div {
    row()
        .w_full()
        .min_w_0()
        .flex_none()
        .h(LINE_HEIGHT + CARD_INSET * 2.)
        .px(CARD_INSET)
        .gap(px(10.))
        .text_size(px(BODY_TEXT.into()))
        .line_height(LINE_HEIGHT)
        .font_weight(FontWeight::NORMAL)
}

pub(super) fn glyph(symbol: Symbol, color: Hsla) -> Div {
    let mark = match symbol {
        Symbol::System(name, fallback) => {
            let side = if cfg!(target_os = "macos") {
                GLYPH_SLOT
            } else {
                15
            };
            system_icon(name, fallback, side)
                .points(BODY_TEXT)
                .natural_size()
                .weight(FontWeight::NORMAL)
                .color(color)
                .into_any_element()
        }
        other => other.icon(15.).text_color(color).into_any_element(),
    };
    row()
        .size(px(GLYPH_SLOT.into()))
        .flex_none()
        .justify_center()
        .child(mark)
}

#[derive(IntoElement)]
struct Chevron {
    expanded: bool,
}

impl RenderOnce for Chevron {
    fn render(self, window: &mut Window, _: &mut App) -> impl IntoElement {
        let (name, fallback) = if self.expanded {
            ("chevron.down", I::ChevronDown)
        } else {
            ("chevron.right", I::ChevronRight)
        };
        row()
            .w(px(16.))
            .h(HEADER_HEIGHT)
            .flex_none()
            .justify_center()
            .invisible()
            .when(window.is_window_active(), |slot| {
                slot.group_hover(HEADER, |style| style.visible())
            })
            .child(
                system_icon(name, fallback, 16)
                    .points(CAPTION)
                    .natural_size()
                    .weight(FontWeight::SEMIBOLD),
            )
    }
}

fn background(color: Hsla) -> impl IntoElement {
    canvas(
        |_, _, _| (),
        move |bounds, _, window, _| {
            if let Ok(path) = continuous_rect(bounds).build() {
                window.paint_path(path, color);
            } else {
                window.paint_quad(fill(bounds, color).corner_radii(CORNER_RADIUS));
            }
        },
    )
    .absolute()
    .inset_0()
}

fn continuous_rect(bounds: Bounds<Pixels>) -> PathBuilder {
    const REACH: f32 = 1.53;
    const DIAGONAL: f32 = 1. - std::f32::consts::FRAC_1_SQRT_2;
    let short_side = bounds.size.width.min(bounds.size.height);
    let radius = CORNER_RADIUS.min(short_side / (REACH * 2.));
    let x = point(radius, px(0.));
    let y = point(px(0.), radius);
    let mut path = PathBuilder::fill();
    path.move_to(bounds.origin + x * REACH);
    for (corner, start, end) in [
        (bounds.top_right(), -x, y),
        (bounds.bottom_right(), -y, -x),
        (bounds.bottom_left(), x, -y),
        (bounds.origin, y, x),
    ] {
        let a = start * DIAGONAL;
        let b = end * DIAGONAL;
        path.line_to(corner + start * REACH);
        path.cubic_bezier_to(corner + a + b, corner + a * 3., corner + a * 2.);
        path.cubic_bezier_to(corner + end * REACH, corner + b * 2., corner + b * 3.);
    }
    path.close();
    path
}
