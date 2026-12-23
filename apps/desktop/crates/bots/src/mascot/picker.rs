use super::{AUTO, Item, Mascot, Options, Part};
use crate::{
    art::Artwork,
    sheet::{self, Sheet},
};
use desktop_ui::{column, icon, row};
use gpui::{
    App, Context, DismissEvent, Div, Entity, EventEmitter, FontWeight, IntoElement, Render,
    RenderImage, Role, Window, div, img, linear_color_stop, linear_gradient, prelude::*, px, rgb,
};
use gpui_component::{
    ActiveTheme,
    button::{Button, ButtonVariants},
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;
use std::{rc::Rc, sync::Arc};

const SWATCH_SIDE: f32 = 24.;
const CELL_SIDE: f32 = SWATCH_SIDE * 1.4;
const GAP: f32 = 6.;
const SIDEBAR: f32 = 190.;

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
    const WIDTH: f32 = 680.;

    fn submit(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        cx.emit(self.look.clone());
        cx.emit(DismissEvent);
    }
}

impl Picker {
    pub fn open(
        look: Mascot,
        options: Rc<Options>,
        art: &Artwork,
        window: &mut Window,
        cx: &mut App,
    ) -> Entity<Self> {
        let picker = cx.new(|cx| Self {
            look,
            options,
            art: art.watch(cx),
            part: None,
            previous: None,
        });
        sheet::present(&picker, window, cx);
        picker
    }

    fn categories(&self, width: f32, cx: &Context<Self>) -> Div {
        let rows = [
            (None, "Color", IconName::Palette),
            (Some(Part::Hat), "Headwear", IconName::Crown),
            (Some(Part::Eyewear), "Eyewear", IconName::Glasses),
        ];
        let selected = cx.theme().foreground.opacity(0.1);
        column()
            .h_full()
            .w(px(width))
            .flex_shrink_0()
            .p(px(10.))
            .gap(px(2.))
            .bg(cx.theme().muted.opacity(0.38))
            .border_r_1()
            .border_color(cx.theme().border)
            .children(rows.into_iter().map(|(choice, label, symbol)| {
                let current = self.part == choice;
                row()
                    .id(label)
                    .h(px(30.))
                    .px(px(9.))
                    .gap(px(8.))
                    .rounded(px(6.))
                    .role(Role::Button)
                    .aria_label(label)
                    .aria_selected(current)
                    .tab_index(0)
                    .when(current, |row| row.bg(selected))
                    .hover(|style| style.bg(selected))
                    .cursor_pointer()
                    .child(icon(symbol, 16.).text_color(cx.theme().primary))
                    .child(label)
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
            .h(px(side + 40.))
            .flex_shrink_0()
            .when_some(self.previous.clone(), |row, data| {
                row.child(img(data).size(px(side)))
            })
    }

    fn controls(&self, width: f32, cx: &mut Context<Self>) -> Div {
        let controls = column().w_full().gap(px(16.)).p(px(20.)).flex_shrink_0();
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
        let count = ((width + 12.) / 88.).floor().max(1.);
        let side = ((width + 12.) / count).floor() - 12.;
        controls.child(
            row().w_full().flex_wrap().gap(px(12.)).children(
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
        let width = (f32::from(window.viewport_size().width) - 44.).clamp(220., Self::WIDTH - 2.);
        let height = (f32::from(window.viewport_size().height) - 88.).clamp(260., 560.);
        let sidebar = SIDEBAR.min(width * 0.34);
        let content_width = (width - sidebar - 41.).max(76.);
        let side = 180_f32.min(height * 0.34).min(content_width);
        row()
            .w_full()
            .h(px(height))
            .flex_shrink_0()
            .text_size(px(13.))
            .child(self.categories(sidebar, cx))
            .child(
                column()
                    .h_full()
                    .flex_1()
                    .min_w_0()
                    .child(self.preview(side, cx))
                    .child(sheet::divider(cx))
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
                            .child(self.controls(content_width, cx)),
                    )
                    .child(sheet::divider(cx))
                    .child(
                        row()
                            .justify_end()
                            .p(px(16.))
                            .gap(px(8.))
                            .flex_shrink_0()
                            .child(Button::new("cancel-look").label("Cancel").on_click(
                                cx.listener(|picker, _, window, cx| picker.cancel(window, cx)),
                            ))
                            .child(Button::new("finish-look").primary().label("Done").on_click(
                                cx.listener(|picker, _, window, cx| picker.submit(window, cx)),
                            )),
                    ),
            )
    }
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
    let fill = |a, b| linear_gradient(180., linear_color_stop(a, 0.), linear_color_stop(b, 1.));
    let ring = cx.theme().muted_foreground;
    let mut paint = column()
        .size(px(SWATCH_SIDE))
        .rounded_full()
        .overflow_hidden()
        .relative();
    match colors.as_slice() {
        [first, middle, last] => {
            paint = paint
                .child(
                    div()
                        .h(px(12.))
                        .rounded_t(px(12.))
                        .bg(fill(*first, *middle)),
                )
                .child(div().h(px(12.)).rounded_b(px(12.)).bg(fill(*middle, *last)));
        }
        [start, end] => paint = paint.bg(fill(*start, *end)),
        [color, ..] => paint = paint.bg(*color),
        [] => paint = paint.bg(ring),
    }
    if auto {
        paint = paint.child(
            row()
                .absolute()
                .size_full()
                .justify_center()
                .font_weight(FontWeight::SEMIBOLD)
                .child(icon(IconName::WandSparkles, 12.).text_color(gpui::white())),
        );
    }
    let title = title.to_owned();
    row()
        .id(format!("swatch-{title}"))
        .role(Role::Button)
        .aria_label(title.clone())
        .aria_selected(selected)
        .tab_index(0)
        .size(px(CELL_SIDE))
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

fn balanced(count: usize, width: f32) -> usize {
    let fitting = (((width + GAP) / (CELL_SIDE + GAP)) as usize).max(1);
    count.div_ceil(count.div_ceil(fitting).max(1)).max(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn swatches_balance_across_rows_even_when_one_more_would_fit() {
        assert_eq!(balanced(18, 449.), 9);
        assert_eq!(balanced(12, 449.), 6);
        assert_eq!(balanced(11, 449.), 11);
        assert_eq!(balanced(9, 100.), 2);
    }
}
