use super::*;
use crate::widgets::*;
use desktop_ui::{column, icon, muted, row};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName as I;

pub(super) const CARD_INSET: Pixels = px(10.);
pub(super) const HEADER_GAP: Pixels = px(6.);

pub(super) struct CardColors {
    pub background: Hsla,
    pub divider: Hsla,
}

impl CardColors {
    pub fn new(primary: Hsla) -> Self {
        Self {
            background: primary.opacity(0.034),
            divider: primary.opacity(0.05),
        }
    }
}

impl Inspector {
    pub(super) fn card(
        &self,
        title: &'static str,
        rows: Vec<AnyElement>,
        cx: &Context<Self>,
    ) -> Div {
        let rows = rows
            .into_iter()
            .map(|item| div().w_full().p(CARD_INSET).child(item).into_any_element());
        self.full_width_card(title, rows, cx)
    }

    pub(super) fn full_width_card(
        &self,
        title: &'static str,
        rows: impl IntoIterator<Item = AnyElement>,
        cx: &Context<Self>,
    ) -> Div {
        self.card_with_accessory(title, rows, None, cx)
    }

    pub(super) fn card_with_accessory(
        &self,
        title: &'static str,
        rows: impl IntoIterator<Item = AnyElement>,
        accessory: Option<AnyElement>,
        cx: &Context<Self>,
    ) -> Div {
        let closed = self.collapsed.contains(title);
        let tab = self.tab;
        let header = disclosure_button(title, !closed)
            .focus_visible(|s| s.text_color(cx.theme().foreground))
            .flex_1()
            .h(px(16.))
            .px(CARD_INSET)
            .text_size(px(12.))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(cx.theme().muted_foreground)
            .hover(|s| s.text_color(cx.theme().foreground))
            .child(label(title))
            .child(icon(
                if closed {
                    I::ChevronRight
                } else {
                    I::ChevronDown
                },
                11.,
            ))
            .on_click(cx.listener(move |this, _, _, cx| {
                if this.tab == tab {
                    this.toggle_section(title, cx);
                }
            }));
        let mut card = column()
            .w_full()
            .px(CARD_INSET)
            .flex_shrink_0()
            .gap(HEADER_GAP)
            .child(row().w_full().child(header).children(accessory));
        if !closed {
            card = card.child(card_rows(rows, cx));
        }
        card
    }

    fn cards(&mut self, cx: &Context<Self>) -> AnyElement {
        let scroll = self.offsets.entry(self.tab).or_default().clone();
        let cards = match self.tab {
            Tab::Info => self.info(cx),
            Tab::Machine => self.stats(cx),
            Tab::Harness => self.harness(cx),
            _ => unreachable!(),
        };
        let mut view = column()
            .id("inspector-cards")
            .size_full()
            .overflow_y_scroll()
            .track_scroll(&scroll)
            .py(CARD_INSET)
            .gap(CARD_INSET)
            .text_size(px(12.));
        if cards.is_empty() && self.errors.is_empty() {
            let (name, symbol, glyph) = self.tab.label();
            let message = if self.loading.is_empty() {
                "No data available."
            } else {
                "Loading…"
            };
            view = view.child(empty_state(
                name,
                message,
                desktop_ui::system_icon(symbol, glyph, 48).points(37),
                cx,
            ));
        }
        let show_refresh = self.tab != Tab::Info || !self.errors.is_empty() || cards.is_empty();
        view = view.children(cards);
        for (key, error) in &self.errors {
            view = view.child(
                muted(format!("{key} · {error}"), cx)
                    .text_size(px(11.))
                    .px(px(14.)),
            );
        }
        view.when(show_refresh, |view| {
            view.child(
                row().flex_shrink_0().justify_center().child(
                    tool("refresh-inspector", I::RefreshCw, "Refresh", cx)
                        .on_click(cx.listener(|this, _, _, cx| this.refresh(cx))),
                ),
            )
        })
        .into_any_element()
    }
}

pub(super) fn disclosure_button(title: &'static str, expanded: bool) -> Stateful<Div> {
    row()
        .id(title)
        .role(Role::Button)
        .aria_label(title)
        .aria_expanded(expanded)
        .focusable()
        .tab_stop(true)
        .min_w_0()
        .cursor_pointer()
}

pub(super) fn card_rows(rows: impl IntoIterator<Item = AnyElement>, cx: &App) -> Div {
    let colors = CardColors::new(cx.theme().foreground);
    column()
        .w_full()
        .rounded(px(10.))
        .overflow_hidden()
        .bg(colors.background)
        .children(divided_rows(rows, colors.divider))
}

pub(super) fn divided_rows(
    rows: impl IntoIterator<Item = AnyElement>,
    color: Hsla,
) -> impl Iterator<Item = AnyElement> {
    rows.into_iter().enumerate().flat_map(move |(index, item)| {
        let divider =
            (index > 0).then(|| div().mx(CARD_INSET).h(px(1.)).bg(color).into_any_element());
        divider.into_iter().chain([item])
    })
}

impl Render for Inspector {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let body = match self.tab {
            Tab::Media | Tab::Links => self.galleries[&self.tab].view.clone().into_any_element(),
            Tab::Files => div()
                .size_full()
                .children(self.tree.clone())
                .into_any_element(),
            _ => self.cards(cx),
        };
        column()
            .id("workspace-inspector")
            .size_full()
            .min_w_0()
            .min_h_0()
            .overflow_hidden()
            .text_color(cx.theme().sidebar_foreground)
            .child(self.tab_bar(window, cx))
            .child(div().relative().w_full().min_h_0().flex_1().child(body))
    }
}
