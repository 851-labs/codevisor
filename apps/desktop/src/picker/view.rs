use super::{
    Palette, Pick,
    results::{
        Choice, DIVIDER, Glyph, HEADING_BOTTOM, HEADING_LINE, HEADING_TOP, INPUT_HEIGHT,
        INPUT_INSET, ITEM_HEIGHT, LIST_INSET, Row,
    },
    shortcuts,
};
use desktop_ui::{Spinner, choices, column, icon, material, muted, row, system_icon};
use gpui::{App, Context, Div, IntoElement, Render, Role, Window, div, list, prelude::*, px};
use gpui_component::{
    ActiveTheme, Sizable, Size,
    button::{Button, ButtonVariants},
    input::Input,
    scroll::Scrollbar,
};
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
                div()
                    .w_full()
                    .flex_none()
                    .h(px(INPUT_HEIGHT))
                    .child(self.search(cx).size_full()),
            )
            .child(self.list(cx))
    }
}

impl Palette {
    fn search(&self, cx: &App) -> Input {
        let field =
            choices::inline_search(&self.input, LABEL, cx).when(cx.theme().is_dark(), |field| {
                field
                    .prefix(
                        system_icon("magnifyingglass", IconName::Search, 15)
                            .points(13)
                            .natural_size()
                            .color(gpui::rgb(0xc8cad8).into()),
                    )
                    .border_color(gpui::white().opacity(0.012))
                    .text_color(material::label(cx))
                    .bg(gpui::white().opacity(0.098))
            });
        if self.input.read(cx).value().is_empty() {
            return field;
        }
        let input = self.input.clone();
        let clear = Button::new("clear-command-search")
            .text()
            .xsmall()
            .tab_stop(false)
            .accessibility_label("Clear search")
            .debug_selector(|| "clear-command-search".into())
            .size(px(25.))
            .p_0()
            .child(
                system_icon("xmark.circle.fill", gpui_component::IconName::Close, 17)
                    .points(13)
                    .natural_size()
                    .color(material::label(cx)),
            )
            .on_click(move |_, window, cx| {
                input.update(cx, |input, cx| {
                    if !input.is_composing() {
                        input.clean(window, cx);
                        input.focus(window, cx);
                    }
                });
            });
        field
            .cleanable(false)
            .suffix(div().mr(-Size::Small.input_px() - px(1.)).child(clear))
    }

    fn list(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let count = self.results.items.len();
        let message = self.results.announcement(&self.sections, self.cursor);
        column()
            .id("palette-results")
            .role(Role::ListBox)
            .aria_label(LABEL)
            .aria_value(choices::result_count(count))
            .map(|results| choices::announce(results, "command-search-status", message))
            .relative()
            .min_h_0()
            .flex_1()
            .w_full()
            .overflow_hidden()
            .when(count == 0, |view| {
                view.items_center().justify_center().child(
                    muted(self.empty, cx)
                        .text_color(secondary(false, cx))
                        .text_size(px(13.)),
                )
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
            Row::Heading(section) => {
                heading(&self.sections[section].title, section, position == 0, cx)
            }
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
                        item.bg(command_highlight(cx))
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

fn heading(title: &str, section: usize, first: bool, cx: &App) -> Div {
    column()
        .w_full()
        .px(px(ITEM_INSET))
        .when(first, |view| view.pt(px(LIST_INSET)))
        .when(!first, |view| {
            view.child(
                column()
                    .h(px(DIVIDER))
                    .justify_center()
                    .child(div().h(px(1.)).bg(
                        material::label(cx).opacity(if cx.theme().is_dark() { 0.11 } else { 0.08 }),
                    )),
            )
        })
        .child(
            muted(title.to_owned(), cx)
                .id(("palette-heading", section))
                .role(Role::Heading)
                .aria_label(title.to_owned())
                .text_color(secondary(false, cx))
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

fn command_highlight(cx: &App) -> gpui::Hsla {
    if cx.theme().is_dark() {
        gpui::rgb(0x0282ff).into()
    } else {
        choices::highlight(cx)
    }
}

fn secondary(active: bool, cx: &App) -> gpui::Hsla {
    if active {
        gpui::white()
    } else if cx.theme().is_dark() {
        gpui::rgb(0x858796).into()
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
