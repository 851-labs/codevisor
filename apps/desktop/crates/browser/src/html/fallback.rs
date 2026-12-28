use super::{Content, Document, HtmlPreview, Link};
use desktop_ui::{column, muted};
use gpui::{Context, Div, div, prelude::*, px};
use gpui_component::{Sizable, button::Button, text::TextView};

impl HtmlPreview {
    pub(super) fn fallback(&self, page: &Document, cx: &Context<Self>) -> Div {
        let revision = self.revision;
        column()
            .size_full()
            .p_3()
            .gap_3()
            .child(self.fallback_header(cx))
            .child(
                column()
                    .id("html-text")
                    .w_full()
                    .flex_1()
                    .min_h_0()
                    .items_center()
                    .p_4()
                    .track_scroll(&self.scroll)
                    .overflow_y_scroll()
                    .children(page.outline.blocks.iter().enumerate().map(|(index, html)| {
                        let owner = cx.weak_entity();
                        div().w_full().flex_none().max_w(px(860.)).child(
                            TextView::html(("preview-outline", index), html.clone())
                                .selectable(true)
                                .scrollable(false)
                                .on_link_click(move |href, event, window, cx| {
                                    if !event.standard_click() {
                                        return;
                                    }
                                    let _ = owner.update(cx, |this, cx| {
                                        if !this.fallback_active(revision) {
                                            return;
                                        }
                                        if let Some(link) = Link::parse(href) {
                                            this.follow(link, window, cx);
                                        } else if let Content::Ready(page) = &this.content
                                            && let Some(section) = page.outline.target(href)
                                        {
                                            this.scroll.scroll_to_top_of_item(section);
                                            cx.notify();
                                        }
                                    });
                                }),
                        )
                    })),
            )
    }

    fn fallback_header(&self, cx: &Context<Self>) -> Div {
        let revision = self.revision;
        let can_retry = self.fallback_active(revision) && self.reload.can_retry(revision);
        div()
            .flex()
            .flex_wrap()
            .items_center()
            .gap_2()
            .child(
                muted("Simplified preview. Native HTML layout is unavailable.", cx)
                    .text_size(px(12.)),
            )
            .when(can_retry, |header| {
                header.child(
                    Button::new("retry-html-preview")
                        .label("Retry")
                        .small()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if this.fallback_active(revision) && this.reload.retry(revision) {
                                cx.notify();
                            }
                        })),
                )
            })
    }

    fn fallback_active(&self, revision: u64) -> bool {
        self.revision == revision
            && self.reload.fallback()
            && !self.covered
            && self.preparing.is_none()
            && matches!(self.content, Content::Ready(_))
    }
}
