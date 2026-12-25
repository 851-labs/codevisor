use super::{Content, Document, HtmlPreview, Link};
use desktop_ui::{column, muted};
use gpui::{Context, Div, div, prelude::*, px};
use gpui_component::text::TextView;

impl HtmlPreview {
    pub(super) fn fallback(&self, page: &Document, cx: &Context<Self>) -> Div {
        let revision = self.revision;
        column()
            .size_full()
            .p_3()
            .gap_3()
            .child(
                muted("Simplified preview. Native HTML layout is unavailable.", cx)
                    .text_size(px(12.)),
            )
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
                                        if this.revision != revision
                                            || !this.unavailable
                                            || this.covered
                                            || this.preparing.is_some()
                                        {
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
}
