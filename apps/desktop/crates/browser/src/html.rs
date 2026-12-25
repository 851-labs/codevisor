mod document;
mod reload;
mod surface;

use desktop_ui::{column, muted};
use document::Document;
use gpui::{Context, Render, SharedString, Task, Window, div, prelude::*, px};
use gpui_component::{Sizable, spinner::Spinner, text::TextView};
use std::time::Duration;
use surface::Surface;

pub struct HtmlPreview {
    source: SharedString,
    revision: u64,
    content: Content,
    preparing: Option<Task<()>>,
    covered: bool,
    surface: Option<Surface>,
    unavailable: bool,
}

enum Content {
    Loading,
    Ready(Document),
    TooLarge,
}

impl HtmlPreview {
    pub fn new(source: SharedString, cx: &mut Context<Self>) -> Self {
        let mut preview = Self {
            source,
            revision: 1,
            content: Content::Loading,
            preparing: None,
            covered: false,
            surface: None,
            unavailable: false,
        };
        preview.prepare(false, cx);
        preview
    }

    pub fn set_source(&mut self, source: SharedString, cx: &mut Context<Self>) {
        if source != self.source {
            self.source = source;
            self.revision += 1;
            self.prepare(true, cx);
        }
    }

    pub fn cover(&mut self, covered: bool, cx: &mut Context<Self>) {
        if self.covered != covered {
            self.covered = covered;
            cx.notify();
        }
    }

    fn prepare(&mut self, delay: bool, cx: &mut Context<Self>) {
        let revision = self.revision;
        let source = self.source.clone();
        self.preparing = Some(cx.spawn(async move |weak, cx| {
            if delay {
                cx.background_executor()
                    .timer(Duration::from_millis(120))
                    .await;
            }
            let page = cx
                .background_executor()
                .spawn(async move { Document::build(&source) })
                .await;
            let _ = weak.update(cx, |this, cx| {
                if this.revision != revision {
                    return;
                }
                this.preparing = None;
                this.content = match page {
                    Some(doc) => Content::Ready(doc),
                    None => {
                        this.surface = None;
                        Content::TooLarge
                    }
                };
                cx.notify();
            });
        }));
    }

    fn present(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self
            .surface
            .as_ref()
            .is_some_and(|s| *s.host != window.window_handle())
        {
            self.surface = None;
            self.unavailable = false;
        }
        if self.covered || self.unavailable || self.preparing.is_some() {
            return;
        }
        let Content::Ready(page) = &self.content else {
            return;
        };
        if self.surface.is_none() {
            self.surface = Surface::open(window, cx);
        }
        if !self
            .surface
            .as_mut()
            .is_some_and(|surface| surface.apply(&page.html, self.revision, cx))
        {
            self.unsupported(cx);
        }
    }

    fn unsupported(&mut self, cx: &mut Context<Self>) {
        self.surface = None;
        self.unavailable = true;
        cx.notify();
    }
}

impl Render for HtmlPreview {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.present(window, cx);
        let root = column()
            .size_full()
            .min_h_0()
            .min_w_0()
            .overflow_hidden()
            .items_center()
            .justify_center();
        if self.covered {
            return root;
        }
        match &self.content {
            Content::TooLarge => root.child(
                muted(
                    "This HTML file is too large to preview. Open the source to view it.",
                    cx,
                )
                .p_4(),
            ),
            Content::Ready(page) if self.unavailable => root.child(
                column()
                    .size_full()
                    .p_3()
                    .gap_3()
                    .child(
                        muted("Simplified preview. Native HTML layout is unavailable.", cx)
                            .text_size(px(12.)),
                    )
                    .child(
                        div()
                            .id("html-text")
                            .w_full()
                            .flex_1()
                            .overflow_y_scroll()
                            .child(
                                column().w_full().items_center().p_4().child(
                                    div().w_full().max_w(px(860.)).child(
                                        TextView::html(
                                            ("preview-outline", cx.entity_id()),
                                            page.outline.clone(),
                                        )
                                        .selectable(true),
                                    ),
                                ),
                            ),
                    ),
            ),
            _ => match self.surface.as_ref().filter(|surface| surface.ready) {
                Some(surface) => root.child(surface.element(window, cx)),
                None => root.child(Spinner::new().small()),
            },
        }
    }
}
