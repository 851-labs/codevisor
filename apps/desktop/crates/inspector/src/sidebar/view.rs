use super::*;
use crate::widgets::*;
use desktop_ui::{column, icon, muted, row};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName as I;

impl Tab {
    fn label(self) -> (&'static str, I) {
        match self {
            Tab::Info => ("Info", I::Info),
            Tab::Harness => ("Harness", I::Sparkles),
            Tab::Machine => ("Machine", I::Monitor),
            Tab::Media => ("Media", I::Images),
            Tab::Links => ("Links", I::Link),
            Tab::Files => ("Files", I::Folder),
        }
    }
}

impl Inspector {
    fn step(&mut self, forward: bool, win: &mut Window, cx: &mut Context<Self>) {
        let tabs = self.available();
        let Some(index) = tabs.iter().position(|tab| *tab == self.tab) else {
            return;
        };
        let next = if forward {
            index + 1
        } else {
            index.saturating_sub(1)
        };
        if let Some(tab) = tabs.get(next) {
            self.select(*tab, win, cx);
        }
    }

    fn arrow(&self, forward: bool, cx: &Context<Self>) -> Stateful<Div> {
        let (id, glyph) = if forward {
            ("later", I::ChevronRight)
        } else {
            ("earlier", I::ChevronLeft)
        };
        let offset = self.tabs.offset().x;
        let visible = if forward {
            self.tabs.bounds().size.width == px(0.) || -offset < self.tabs.max_offset().x - px(1.)
        } else {
            offset < px(-1.)
        };
        row()
            .id(id)
            .w(px(17.))
            .h(px(26.))
            .justify_center()
            .flex_shrink_0()
            .rounded_full()
            .when(visible, |s| {
                s.cursor_pointer()
                    .hover(|s| s.bg(cx.theme().foreground.opacity(0.08)))
                    .child(icon(glyph, 11.))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let width = (this.tabs.bounds().size.width - px(45.)).max(px(50.));
                        let mut offset = this.tabs.offset();
                        offset.x = (offset.x + if forward { -width } else { width })
                            .clamp(-this.tabs.max_offset().x, px(0.));
                        this.tabs.set_offset(offset);
                        cx.notify();
                    }))
            })
    }

    fn tab_bar(&self, cx: &Context<Self>) -> Div {
        let strip = row()
            .id("inspector-tabs")
            .flex_1()
            .min_w_0()
            .overflow_x_scroll()
            .track_scroll(&self.tabs)
            .track_focus(&self.focus)
            .on_scroll(cx.listener(|_, _, _, cx| cx.notify()))
            .on_key_down(cx.listener(|this, e: &KeyDownEvent, win, cx| {
                if matches!(e.keystroke.key.as_str(), "left" | "right") {
                    this.step(e.keystroke.key == "right", win, cx);
                    cx.stop_propagation();
                }
            }))
            .children(self.available().into_iter().map(|tab| {
                let selected = self.tab == tab;
                let (name, glyph) = tab.label();
                row()
                    .id(name)
                    .flex_shrink_0()
                    .gap(px(4.))
                    .px(px(10.))
                    .h(px(26.))
                    .rounded_full()
                    .cursor_pointer()
                    .text_size(px(11.))
                    .text_color(cx.theme().muted_foreground)
                    .when(selected, |s| {
                        s.text_color(cx.theme().foreground)
                            .bg(cx.theme().background)
                            .border_1()
                            .border_color(cx.theme().foreground.opacity(0.08))
                            .font_weight(FontWeight::SEMIBOLD)
                    })
                    .when(!selected, |s| {
                        s.hover(|s| s.bg(cx.theme().foreground.opacity(0.05)))
                    })
                    .child(icon(glyph, 11.))
                    .child(name)
                    .on_click(cx.listener(move |this, _, win, cx| {
                        this.focus.focus(win, cx);
                        this.select(tab, win, cx);
                    }))
            }));
        row()
            .w_full()
            .h(px(42.))
            .flex_shrink_0()
            .child(self.arrow(false, cx))
            .child(strip)
            .child(self.arrow(true, cx))
    }

    pub(super) fn card(
        &self,
        title: &'static str,
        rows: Vec<AnyElement>,
        cx: &Context<Self>,
    ) -> Div {
        let closed = self.collapsed.contains(title);
        let header = row()
            .id(title)
            .w_full()
            .h(px(16.))
            .px(px(10.))
            .cursor_pointer()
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
                if !this.collapsed.remove(title) {
                    this.collapsed.insert(title);
                }
                cx.notify();
            }));
        let mut card = column()
            .w_full()
            .px(px(10.))
            .flex_shrink_0()
            .gap(px(6.))
            .child(header);
        if !closed {
            let mut body = column()
                .w_full()
                .rounded(px(10.))
                .overflow_hidden()
                .bg(cx.theme().foreground.opacity(0.034));
            for (index, item) in rows.into_iter().enumerate() {
                if index > 0 {
                    body = body.child(
                        div()
                            .mx(px(10.))
                            .h(px(1.))
                            .bg(cx.theme().foreground.opacity(0.05)),
                    );
                }
                body = body.child(div().w_full().p(px(10.)).child(item));
            }
            card = card.child(body);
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
            .py(px(10.))
            .gap(px(10.))
            .text_size(px(12.));
        if cards.is_empty() && self.errors.is_empty() {
            let (name, glyph) = self.tab.label();
            let message = if self.loading.is_empty() {
                "No data available."
            } else {
                "Loading…"
            };
            view = view.child(hint(name, message, glyph, cx));
        }
        view = view.children(cards);
        for (key, error) in &self.errors {
            view = view.child(
                muted(format!("{key} · {error}"), cx)
                    .text_size(px(11.))
                    .px(px(14.)),
            );
        }
        view.child(
            row().flex_shrink_0().justify_center().child(
                tool("refresh-inspector", I::RefreshCw, "Refresh", cx)
                    .on_click(cx.listener(|this, _, _, cx| this.refresh(cx))),
            ),
        )
        .into_any_element()
    }
}

impl Render for Inspector {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let body = match self.tab {
            Tab::Media | Tab::Links => self.galleries[&self.tab].clone().into_any_element(),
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
            .bg(cx.theme().sidebar)
            .text_color(cx.theme().sidebar_foreground)
            .child(self.tab_bar(cx))
            .child(div().w_full().min_h_0().flex_1().child(body))
    }
}
