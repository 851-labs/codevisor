use super::{
    Palette, Pick,
    results::{
        Choice, DIVIDER, Glyph, HEADING_BOTTOM, HEADING_LINE, HEADING_TOP, INPUT_HEIGHT,
        INPUT_INSET, ITEM_HEIGHT, LIST_INSET, Row,
    },
    shortcuts,
};
use desktop_ui::{Spinner, choices, column, icon, material, muted, row};
use gpui::{App, Context, Div, IntoElement, Render, Role, Window, div, list, prelude::*, px};
use gpui_component::{ActiveTheme, Sizable, scroll::Scrollbar};
use gpui_kit_assets::IconName;

const LABEL: &str = "Command palette";
const ITEM_INSET: f32 = 11.;
const ICON_SIZE: f32 = 16.;
const GAP: f32 = 8.;

impl Render for Palette {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        column()
            .size_full()
            .text_size(px(13.))
            .text_color(material::label(cx))
            .pt(px(INPUT_INSET))
            .px(px(INPUT_INSET))
            .on_mouse_down_out(cx.listener(|_, _, _, cx| cx.emit(Pick::Cancel)))
            .child(
                div().w_full().flex_none().h(px(INPUT_HEIGHT)).child(
                    choices::search_field(&self.input, LABEL, cx)
                        .size_full()
                        .prefix(
                            desktop_ui::system_icon("magnifyingglass", IconName::Search, 15)
                                .points(12)
                                .natural_size()
                                .color(material::label(cx).opacity(0.58)),
                        )
                        .pl(px(11.))
                        .gap(px(8.))
                        .pb(px(1.))
                        .border_color(material::label(cx).opacity(0.04))
                        .bg(material::label(cx).opacity(0.11))
                        .when(!cx.theme().is_dark(), |input| {
                            input.border_color(material::label(cx).opacity(0.012)).bg(
                                gpui::linear_gradient(
                                    180.,
                                    gpui::linear_color_stop(gpui::rgb(0xe0e0e0), 0.22),
                                    gpui::linear_color_stop(gpui::rgb(0xe5e5e5), 0.62),
                                ),
                            )
                        }),
                ),
            )
            .child(self.list(cx))
    }
}

impl Palette {
    fn list(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let count = self.results.items.len();
        column()
            .id("palette-results")
            .role(Role::ListBox)
            .aria_label(LABEL)
            .aria_value(if count == 1 {
                "1 result".to_owned()
            } else {
                format!("{count} results")
            })
            .relative()
            .min_h_0()
            .flex_1()
            .w_full()
            .overflow_hidden()
            .when(count == 0, |view| {
                view.items_center()
                    .justify_center()
                    .child(muted(self.empty, cx))
            })
            .when(count > 0, |view| {
                view.child(
                    list(
                        self.scroll.clone(),
                        cx.processor(|this, index, _, cx| this.row(index, cx).into_any_element()),
                    )
                    .size_full(),
                )
                .child(Scrollbar::vertical(&self.scroll))
            })
    }

    fn row(&self, position: usize, cx: &Context<Self>) -> Div {
        match self.results.rows[position] {
            Row::Heading(section) => heading(&self.sections[section].title, position == 0, cx),
            Row::Item(cursor) => {
                let hit = &self.results.items[cursor];
                let choice = hit.choice(&self.sections);
                let index = hit.index;
                let active = self.cursor == Some(cursor);
                let revision = self.revision;
                let last = position + 1 == self.results.rows.len();
                let option = row()
                    .id(("palette-item", index))
                    .role(Role::ListBoxOption)
                    .aria_label(choice.title.clone())
                    .aria_position_in_set(cursor + 1)
                    .aria_size_of_set(self.results.items.len())
                    .aria_selected(active)
                    .when_some(choice.description(), |item, description| {
                        item.aria_description(description)
                    })
                    .cursor_pointer()
                    .w_full()
                    .h(px(ITEM_HEIGHT))
                    .px(px(ITEM_INSET))
                    .gap(px(GAP))
                    .rounded(px(5.))
                    .when(last, |item| item.rounded_b(px(14.)))
                    .when(active, |item| {
                        item.bg(selection(cx))
                            .text_color(gpui::white())
                            .aria_active_descendant()
                    })
                    .child(glyph(choice, active, cx))
                    .child(label(choice, active, cx))
                    .when_some(choice.status, |item, status| {
                        item.child(
                            div()
                                .flex_none()
                                .text_color(secondary(active, cx))
                                .pt(px(2.))
                                .child(status),
                        )
                    })
                    .when_some(choice.shortcut.as_ref(), |item, shortcut| {
                        let text = shortcuts::label(shortcut, cfg!(target_os = "macos"));
                        item.aria_keyshortcuts(text.clone()).child(
                            div()
                                .flex_none()
                                .text_color(secondary(active, cx))
                                .pt(px(2.))
                                .child(text),
                        )
                    })
                    .on_mouse_move(
                        cx.listener(move |this, event: &gpui::MouseMoveEvent, _, cx| {
                            if revision == this.revision {
                                this.hover(cursor, event.position, cx)
                            }
                        }),
                    )
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if revision == this.revision {
                            this.select(index, cx);
                        }
                    }));
                div()
                    .w_full()
                    .when(last, |view| view.pb(px(LIST_INSET)))
                    .child(option)
            }
        }
    }
}

fn heading(title: &str, first: bool, cx: &App) -> Div {
    column()
        .w_full()
        .px(px(ITEM_INSET))
        .when(first, |view| view.pt(px(LIST_INSET)))
        .when(!first, |view| {
            view.child(
                column()
                    .h(px(DIVIDER))
                    .justify_center()
                    .child(div().h(px(1.)).bg(material::label(cx).opacity(0.08))),
            )
        })
        .child(
            muted(title.to_owned(), cx)
                .text_color(material::secondary(cx))
                .ml(px(ICON_SIZE + GAP))
                .mt(px(HEADING_TOP))
                .mb(px(HEADING_BOTTOM))
                .h(px(HEADING_LINE))
                .line_height(px(HEADING_LINE))
                .text_size(px(12.))
                .truncate(),
        )
}

fn label(choice: &Choice, active: bool, cx: &App) -> Div {
    row()
        .min_w_0()
        .flex_1()
        .pt(px(2.))
        .gap(px(6.))
        .overflow_hidden()
        .child(
            div()
                .flex_shrink_0()
                .max_w_full()
                .truncate()
                .child(choice.title.clone()),
        )
        .when(!choice.subtitle.is_empty(), |view| {
            view.child(
                div()
                    .min_w_0()
                    .truncate()
                    .text_color(secondary(active, cx))
                    .child(choice.subtitle.clone()),
            )
        })
}

fn selection(cx: &App) -> gpui::Hsla {
    if cx.theme().is_dark() {
        cx.theme().primary
    } else {
        gpui::rgb(0x0278fc).into()
    }
}

fn secondary(active: bool, cx: &App) -> gpui::Hsla {
    if active {
        gpui::white()
    } else {
        material::secondary(cx)
    }
}

fn glyph(choice: &Choice, active: bool, cx: &App) -> Div {
    let slot = row()
        .size(px(ICON_SIZE))
        .flex_none()
        .justify_center()
        .text_color(secondary(active, cx));
    let red = if active {
        gpui::white()
    } else {
        gpui::rgb(0xff3b30).into()
    };
    let blue = if active {
        gpui::white()
    } else {
        cx.theme().primary
    };
    match &choice.glyph {
        Glyph::Working => slot.child(
            Spinner::new()
                .with_size(px(13.))
                .color(secondary(active, cx)),
        ),
        Glyph::Waiting => slot.child(
            div()
                .rounded_full()
                .size(px(10.))
                .bg(red.opacity(0.18))
                .border(px(1.25))
                .border_color(red),
        ),
        Glyph::Error => slot.child(div().rounded_full().size(px(8.)).bg(red)),
        Glyph::Unread => slot.child(div().rounded_full().size(px(10.)).bg(blue)),
        Glyph::Symbol(name) => slot.child(super::symbols::render(*name, &choice.title, ICON_SIZE)),
        Glyph::Harness(id) => slot.child(desktop_icons::harness(id, 13.)),
        Glyph::Bot => slot.child(
            row()
                .size(px(18.))
                .flex_none()
                .rounded_full()
                .justify_center()
                .bg(gpui::linear_gradient(
                    180.,
                    gpui::linear_color_stop(gpui::rgb(0xa6abb8), 0.),
                    gpui::linear_color_stop(gpui::rgb(0x858a94), 1.),
                ))
                .child(icon(IconName::Sparkles, 9.).text_color(gpui::white())),
        ),
    }
}
