use super::HtmlPreview;
use crate::platform::{Config, Event, Events, Preview, PreviewQuery, ScrollPosition, WebView};
use futures::{
    channel::oneshot,
    future::{Either, select},
};
use gpui::{AnyElement, AnyWindowHandle, Context, Task, Window};
use std::{rc::Rc, time::Duration};

pub(super) struct Surface {
    pub host: Rc<AnyWindowHandle>,
    view: WebView,
    transition: Option<Task<()>>,
    _driver: Task<()>,
}

impl Surface {
    pub(super) fn open(
        window: &mut Window,
        cx: &mut Context<HtmlPreview>,
    ) -> anyhow::Result<Option<Self>> {
        #[cfg(target_os = "linux")]
        if !crate::platform::inline_previews() {
            return Ok(None);
        }
        let config = Config::Preview(Preview::Html);
        let (tx, rx) = async_channel::bounded(32);
        let view = WebView::new(&config, Events::new(tx, &config), window, cx)?;
        let host = Rc::new(window.window_handle());
        let attached = Rc::downgrade(&host);
        let driver = cx.spawn_in(window, async move |preview, cx| {
            let timeout = cx.background_executor().timer(Duration::from_secs(10));
            let mut opening = true;
            futures::pin_mut!(timeout);
            loop {
                let event = if opening {
                    match select(Box::pin(rx.recv()), &mut timeout).await {
                        Either::Left((Ok(event), _)) => event,
                        _ => Event::Failed(crate::platform::Failure::Unavailable),
                    }
                } else {
                    let Ok(event) = rx.recv().await else { break };
                    event
                };
                if matches!(event, Event::Ready) {
                    opening = false;
                }
                let Some(host) = attached.upgrade() else {
                    break;
                };
                if cx
                    .update(|window, cx| {
                        let _ = preview.update(cx, |this, cx| {
                            if let Some(surface) = &this.surface
                                && Rc::ptr_eq(&surface.host, &host)
                                && *host == window.window_handle()
                            {
                                this.on_preview_event(event, window, cx);
                            }
                        });
                    })
                    .is_err()
                {
                    break;
                }
            }
        });
        Ok(Some(Self {
            host,
            view,
            transition: None,
            _driver: driver,
        }))
    }

    #[cfg(target_os = "macos")]
    pub(super) fn cover(&self, covered: bool) {
        self.view.cover_html(covered);
    }

    pub(super) fn measure(&mut self, cx: &mut Context<HtmlPreview>) {
        self.query(PreviewQuery::ReadPosition, cx);
    }

    pub(super) fn load(&mut self, document: &str, cx: &mut Context<HtmlPreview>) -> bool {
        if self.view.load_preview(document).is_err() {
            return false;
        }
        self.watch_load(cx);
        true
    }

    fn watch_load(&mut self, cx: &mut Context<HtmlPreview>) {
        let host = Rc::downgrade(&self.host);
        self.transition = Some(cx.spawn(async move |weak, cx| {
            cx.background_executor()
                .timer(Duration::from_secs(10))
                .await;
            let _ = weak.update(cx, |this, cx| {
                if let Some(surface) = &this.surface
                    && host.ptr_eq(&Rc::downgrade(&surface.host))
                    && this.reload.loading()
                {
                    this.failed(cx);
                }
            });
        }));
    }

    fn query(&mut self, action: PreviewQuery<'_>, cx: &mut Context<HtmlPreview>) {
        let (tx, rx) = oneshot::channel();
        self.view.preview_query(action, tx);
        let host = Rc::downgrade(&self.host);
        self.transition = Some(cx.spawn(async move |weak, cx| {
            let timeout = cx.background_executor().timer(Duration::from_millis(750));
            futures::pin_mut!(timeout);
            let position = match select(rx, &mut timeout).await {
                Either::Left((Ok(value), _)) => ScrollPosition::read(&value),
                _ => None,
            };
            let _ = weak.update(cx, |this, cx| {
                if let Some(surface) = &this.surface
                    && host.ptr_eq(&Rc::downgrade(&surface.host))
                {
                    this.reload.complete(position);
                    cx.notify();
                }
            });
        }));
    }

    pub(super) fn element(&self, _: &mut Window, cx: &Context<HtmlPreview>) -> AnyElement {
        self.view.element(cx, Rc::downgrade(&self.host))
    }
}

impl HtmlPreview {
    fn on_preview_event(&mut self, event: Event, _window: &mut Window, cx: &mut Context<Self>) {
        match event {
            Event::PreviewLink(link) => self.follow(link, _window, cx),
            Event::PreviewLoaded(Preview::Html) => self.loaded(cx),
            Event::Ready => {
                self.reload.ready();
                cx.notify();
            }
            Event::Failed(_) => self.failed(cx),
            #[cfg(target_os = "windows")]
            Event::Cancelled => self.failed(cx),
            #[cfg(not(target_os = "macos"))]
            Event::Key(crate::platform::keys::Shortcut::Desktop(stroke)) if !self.covered => {
                _window.defer(cx, move |window, cx| {
                    window.dispatch_keystroke(stroke, cx);
                });
            }
            _ => {}
        }
    }

    fn loaded(&mut self, cx: &mut Context<Self>) {
        if !self.reload.loading() {
            return;
        }
        let Some(surface) = &mut self.surface else {
            return;
        };
        surface.transition = None;
        if let Some(position) = self.reload.loaded() {
            surface.query(PreviewQuery::Restore(position), cx);
        }
        cx.notify();
    }
}
