mod layout;

use super::{AUTO, Item, Mascot, Options, Part};
use crate::{
    art::Artwork,
    sheet::{self, Sheet},
};
use desktop_ui::{column, row};
use gpui::{
    App, Context, DismissEvent, Div, EventEmitter, FontWeight, IntoElement, Render, RenderImage,
    Role, Window, div, img, linear_color_stop, linear_gradient, prelude::*, px, rgb,
};
use gpui_component::{ActiveTheme, button::Button, tooltip::Tooltip};
use gpui_kit_assets::IconName;
use layout::{CELL, DISC, GAP, INSET, Layout, RING, SEPARATOR, TILE_GAP, balanced, tile_side};
use std::{rc::Rc, sync::Arc};

pub(crate) struct Picker {
    look: Mascot,
    options: Rc<Options>,
    part: Option<Part>,
    art: Artwork,
    previous: Option<Arc<RenderImage>>,
}

impl EventEmitter<Mascot> for Picker {}
impl EventEmitter<DismissEvent> for Picker {}

impl Sheet for Picker {
    const WIDTH: f32 = layout::WIDTH;

    fn nested_height(window: &Window) -> Option<gpui::Pixels> {
        Some(px(layout::height(window.viewport_size().height.into())))
    }

    fn submit(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        cx.emit(self.look.clone());
        cx.emit(DismissEvent);
    }
}

impl Picker {
    pub fn new(look: Mascot, options: Rc<Options>, art: &Artwork, cx: &mut Context<Self>) -> Self {
        Self {
            look,
            options,
            art: art.watch(cx),
            part: None,
            previous: None,
        }
    }

    fn categories(&self, layout: &Layout, cx: &Context<Self>) -> Div {
        let rows = [
            (None, "Color", "paintpalette", IconName::Palette),
            (Some(Part::Hat), "Headwear", "crown", IconName::Crown),
            (
                Some(Part::Eyewear),
                "Eyewear",
                "eyeglasses",
                IconName::Glasses,
            ),
        ];
        let theme = cx.theme();
        let background = if theme.is_dark() {
            rgb(0x44454c).into()
        } else {
            theme.sidebar
        };
        let hover = theme.foreground.opacity(0.1);
        column()
            .h_full()
            .w(px(layout.sidebar))
            .flex_shrink_0()
            .p(px(10.))
            .rounded_l(px(16.))
            .bg(background)
            .children(rows.into_iter().map(|(choice, label, symbol, fallback)| {
                let current = self.part == choice;
                let tint = if current {
                    gpui::white()
                } else {
                    theme.primary
                };
                row()
                    .id(label)
                    .h(px(32.))
                    .rounded(px(9.))
                    .role(Role::Button)
                    .aria_label(label)
                    .aria_selected(current)
                    .tab_index(0)
                    .when(current, |row| {
                        row.bg(sheet::action_color())
                            .text_color(gpui::white())
                            .font_weight(FontWeight::SEMIBOLD)
                    })
                    .when(!current, |row| row.hover(|style| style.bg(hover)))
                    .cursor_pointer()
                    .child(
                        desktop_ui::system_icon(symbol, fallback, 22)
                            .points(17.)
                            .color(tint),
                    )
                    .map(|row| {
                        if layout.show_labels() {
                            row.px(px(8.)).gap(px(6.)).child(label)
                        } else {
                            row.justify_center()
                                .tooltip(move |window, cx| Tooltip::new(label).build(window, cx))
                        }
                    })
                    .on_click(cx.listener(move |picker, _, _, cx| {
                        picker.part = choice;
                        cx.notify();
                    }))
            }))
    }

    fn preview(&mut self, side: f32, cx: &mut App) -> Div {
        if let Some(data) = self.art.portrait(&self.look, cx) {
            self.previous = Some(data);
        }
        row()
            .w_full()
            .justify_center()
            .h(px(side + 2. * INSET))
            .pb(px(4.))
            .pl(px(2.))
            .flex_shrink_0()
            .when_some(self.previous.clone(), |row, data| {
                row.child(img(data).size(px(side)))
            })
    }

    fn controls(&self, width: f32, cx: &mut Context<Self>) -> Div {
        let controls = column().w_full().gap(px(16.)).p(px(INSET)).flex_shrink_0();
        let Some(part) = self.part else {
            let colors = self
                .options
                .colors
                .iter()
                .map(|color| {
                    let mut look = self.look.clone();
                    look.color.clone_from(&color.id);
                    swatch(
                        &color.title,
                        &color.gradient,
                        false,
                        look == self.look,
                        look,
                        cx,
                    )
                })
                .collect();
            return controls.child(grid(colors, width));
        };
        let mut controls = controls;
        if let Some(item) = self.options.selected(&self.look, part)
            && !item.swatches.is_empty()
        {
            controls = controls.child(self.tints(part, item, width, cx));
        }
        let side = tile_side(width);
        controls.child(
            row().w_full().flex_wrap().gap(px(TILE_GAP)).children(
                self.options
                    .items(part)
                    .iter()
                    .map(|item| self.tile(part, item, side, cx).into_any_element()),
            ),
        )
    }

    fn tints(&self, part: Part, item: &Item, width: f32, cx: &Context<Self>) -> Div {
        let selected = item.shown_tint(part.tint(&self.look));
        let mut cells = Vec::new();
        let mut add = |id: &str, title: &str, hex: &String| {
            let mut look = self.look.clone();
            part.color(&mut look, id.to_owned());
            cells.push(swatch(
                title,
                std::slice::from_ref(hex),
                id == AUTO,
                id == selected,
                look,
                cx,
            ));
        };
        if item.has_auto {
            let accent = self
                .options
                .color(&self.look)
                .and_then(|color| color.accent.clone())
                .unwrap_or_else(|| "#9198A6".into());
            add(AUTO, "Auto", &accent);
        }
        for swatch in &item.swatches {
            add(&swatch.id, &swatch.title, &swatch.hex);
        }
        grid(cells, width)
    }

    fn tile(&self, part: Part, item: &Item, side: f32, cx: &mut Context<Self>) -> impl IntoElement {
        let look = part.wear(&self.look, Some(item));
        let title = item.title.clone();
        let selected = part.worn(&self.look) == item.id;
        let border = cx.theme().muted_foreground;
        let hover = border.opacity(0.28);
        let image = self.art.portrait(&look, cx);
        row()
            .id(format!("item-{}", item.id))
            .size(px(side))
            .flex_shrink_0()
            .justify_center()
            .role(Role::Button)
            .aria_label(title.clone())
            .aria_selected(selected)
            .tab_index(0)
            .rounded(px(14.))
            .border(px(2.5))
            .border_color(if selected {
                border
            } else {
                gpui::transparent_black()
            })
            .when(!selected, |d| d.hover(|style| style.border_color(hover)))
            .focus_visible(|style| style.border_color(border))
            .cursor_pointer()
            .tooltip(move |window, cx| Tooltip::new(title.clone()).build(window, cx))
            .when_some(image, |button, data| {
                button.child(img(data).size(px(side - 12.)))
            })
            .on_click(cx.listener(move |picker, _, _, cx| {
                picker.look = look.clone();
                cx.notify();
            }))
    }
}

impl Render for Picker {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let viewport = window.viewport_size();
        let layout = Layout::for_viewport(viewport.width.into(), viewport.height.into());
        row()
            .w_full()
            .h(px(layout.height))
            .flex_shrink_0()
            .text_size(px(13.))
            .rounded(px(16.))
            .bg(cx.theme().background)
            .child(self.categories(&layout, cx))
            .child(
                div()
                    .w(px(SEPARATOR))
                    .h_full()
                    .flex_shrink_0()
                    .bg(cx.theme().border),
            )
            .child(
                column()
                    .h_full()
                    .flex_1()
                    .min_w_0()
                    .child(self.preview(layout.preview, cx))
                    .child(sheet::divider(cx).flex_shrink_0())
                    .child(
                        column()
                            .flex_1()
                            .min_h_0()
                            .id(match self.part {
                                None => "body-colors",
                                Some(Part::Hat) => "headwear-options",
                                Some(Part::Eyewear) => "eyewear-options",
                            })
                            .overflow_y_scroll()
                            .child(self.controls(layout.content, cx)),
                    )
                    .child(actions(cx)),
            )
    }
}

fn actions(cx: &Context<Picker>) -> Div {
    row()
        .justify_end()
        .py(px(16.))
        .pr(px(16.))
        .gap(px(8.))
        .flex_shrink_0()
        .child(
            sheet::pill(Button::new("cancel-look").label("Cancel"), 70., false, cx)
                .bg(desktop_ui::material::label(cx).opacity(0.11))
                .on_click(cx.listener(|picker, _, window, cx| picker.cancel(window, cx))),
        )
        .child(
            sheet::pill(Button::new("finish-look").label("Done"), 60., true, cx)
                .on_click(cx.listener(|picker, _, window, cx| picker.submit(window, cx))),
        )
}

fn swatch(
    title: &str,
    hexes: &[String],
    auto: bool,
    selected: bool,
    look: Mascot,
    cx: &Context<Picker>,
) -> gpui::AnyElement {
    let colors: Vec<_> = hexes
        .iter()
        .filter_map(|hex| {
            u32::from_str_radix(hex.trim_start_matches('#'), 16)
                .ok()
                .map(rgb)
        })
        .collect();
    let ring = cx.theme().muted_foreground;
    let mut paint = disc(&colors, ring);
    if auto {
        paint = paint.child(
            row()
                .absolute()
                .size_full()
                .justify_center()
                .font_weight(FontWeight::SEMIBOLD)
                .child(
                    desktop_ui::system_icon("wand.and.sparkles", IconName::WandSparkles, 16)
                        .points(12.)
                        .color(gpui::white()),
                ),
        );
    }
    let title = title.to_owned();
    row()
        .id(format!("swatch-{title}"))
        .role(Role::Button)
        .aria_label(title.clone())
        .aria_selected(selected)
        .tab_index(0)
        .size(px(RING))
        .m(px((CELL - RING) / 2.))
        .flex_shrink_0()
        .justify_center()
        .rounded_full()
        .border(px(2.5))
        .border_color(if selected {
            ring
        } else {
            gpui::transparent_black()
        })
        .when(!selected, |d| {
            d.hover(|style| style.border_color(ring.opacity(0.35)))
        })
        .focus_visible(|style| style.border_color(ring))
        .cursor_pointer()
        .tooltip(move |window, cx| Tooltip::new(title.clone()).build(window, cx))
        .child(paint)
        .on_click(cx.listener(move |picker, _, _, cx| {
            picker.look = look.clone();
            cx.notify();
        }))
        .into_any_element()
}

fn disc(colors: &[gpui::Rgba], fallback: gpui::Hsla) -> Div {
    let fill = |a, start, b, end| {
        linear_gradient(180., linear_color_stop(a, start), linear_color_stop(b, end))
    };
    let circle = || {
        column()
            .size(px(DISC))
            .flex_shrink_0()
            .rounded_full()
            .relative()
    };
    let half = || div().relative().w_full().h(px(DISC / 2.)).overflow_hidden();
    match colors {
        [first, middle, last] => circle()
            .child(
                half().child(
                    circle()
                        .absolute()
                        .top_0()
                        .bg(fill(*first, 0., *middle, 0.5)),
                ),
            )
            .child(
                half().child(
                    circle()
                        .absolute()
                        .bottom_0()
                        .bg(fill(*middle, 0.5, *last, 1.)),
                ),
            ),
        [start, end] => circle().bg(fill(*start, 0., *end, 1.)),
        [color, ..] => circle().bg(*color),
        [] => circle().bg(fallback),
    }
}

fn grid(cells: Vec<gpui::AnyElement>, width: f32) -> Div {
    let per_row = balanced(cells.len(), width);
    let mut rows = column().w_full().gap(px(GAP));
    let mut cells = cells.into_iter().peekable();
    while cells.peek().is_some() {
        rows = rows.child(
            row()
                .w_full()
                .justify_center()
                .gap(px(GAP))
                .children(cells.by_ref().take(per_row)),
        );
    }
    rows
}
