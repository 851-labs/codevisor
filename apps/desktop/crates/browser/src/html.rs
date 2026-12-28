mod document;
mod fallback;
mod links;
mod reload;
mod surface;

use desktop_ui::{Spinner, column, muted};
use document::Document;
use gpui::{App, Context, Render, ScrollHandle, SharedString, Task, Window, prelude::*};
use gpui_component::Sizable;
pub(crate) use links::Link;
use reload::{Reload, Step};
use std::time::Duration;
use surface::Surface;

type Open = Box<dyn Fn(&str, &mut Window, &mut App)>;

pub struct HtmlPreview {
    source: SharedString,
    revision: u64,
    content: Content,
    preparing: Option<Task<()>>,
    covered: bool,
    surface: Option<Surface>,
    reload: Reload,
    workspace: bool,
    open: Open,
    scroll: ScrollHandle,
}

enum Content {
    Loading,
    Ready(Document),
    TooLarge,
}

impl HtmlPreview {
    pub fn new(
        source: SharedString,
        workspace: bool,
        open: impl Fn(&str, &mut Window, &mut App) + 'static,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut preview = Self {
            source,
            revision: 1,
            content: Content::Loading,
            preparing: None,
            covered: false,
            surface: None,
            reload: Reload::default(),
            workspace,
            open: Box::new(open),
            scroll: ScrollHandle::new(),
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
            #[cfg(target_os = "macos")]
            if let Some(surface) = &self.surface {
                surface.cover(covered);
            }
            cx.notify();
        }
    }

    fn prepare(&mut self, delay: bool, cx: &mut Context<Self>) {
        let revision = self.revision;
        let workspace = self.workspace;
        let source = self.source.clone();
        self.preparing = Some(cx.spawn(async move |weak, cx| {
            if delay {
                cx.background_executor()
                    .timer(Duration::from_millis(120))
                    .await;
            }
            let page = cx
                .background_executor()
                .spawn(async move { Document::prepare(&source, workspace) })
                .await;
            let _ = weak.update(cx, |this, cx| {
                if this.revision != revision {
                    return;
                }
                this.preparing = None;
                this.content = match page {
                    Some(doc) => Content::Ready(doc),
                    None => {
                        this.detach_surface();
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
            self.detach_surface();
        }
        if self.covered || self.preparing.is_some() {
            return;
        }
        let Content::Ready(page) = &self.content else {
            return;
        };

        match self.reload.next(self.revision) {
            Step::Open => {
                self.surface = self.reload.attach(Surface::open(window, cx));
            }
            Step::Measure => {
                if let Some(surface) = &mut self.surface {
                    surface.measure(cx);
                }
            }
            Step::Load => {
                if let Some(surface) = &mut self.surface
                    && !surface.load(&page.html, cx)
                {
                    self.failed(cx);
                }
            }
            Step::Wait => {}
        }
    }

    fn detach_surface(&mut self) {
        if self.surface.take().is_some() {
            self.reload = Reload::default();
        }
    }

    fn failed(&mut self, cx: &mut Context<Self>) {
        self.surface = None;
        self.reload.failed();
        cx.notify();
    }

    fn follow(&self, link: Link, window: &mut Window, cx: &mut App) {
        if !self.covered
            && self.preparing.is_none()
            && let Content::Ready(page) = &self.content
            && let Some(href) = page.links.get(link)
        {
            (self.open)(href, window, cx);
        }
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
            #[cfg(target_os = "macos")]
            if self.reload.can_cover(self.revision)
                && let Some(surface) = &self.surface
            {
                return root
                    .relative()
                    .child(surface.element(window, cx))
                    .child(gpui::div().absolute().inset_0().occlude());
            }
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
            Content::Ready(page) if self.reload.fallback() => root.child(self.fallback(page, cx)),
            _ => match self.surface.as_ref().filter(|_| !self.reload.opening()) {
                Some(surface) => root.child(surface.element(window, cx)),
                None => root.child(Spinner::new().small()),
            },
        }
    }
}
