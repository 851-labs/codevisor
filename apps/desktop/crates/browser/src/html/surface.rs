use super::HtmlPreview;
use crate::platform::{Config, Event, Events, WebView};
use gpui::{AnyElement, AnyWindowHandle, Context, Task, Window};
use std::{rc::Rc, time::Duration};

pub(super) struct Surface {
    pub host: Rc<AnyWindowHandle>,
    pub ready: bool,
    view: WebView,
    applied: u64,
    _driver: Task<()>,
}

impl Surface {
    pub(super) fn open(window: &mut Window, cx: &mut Context<HtmlPreview>) -> Option<Self> {
        #[cfg(target_os = "linux")]
        if !crate::platform::inline_previews() {
            return None;
        }
        let config = Config::Preview(crate::platform::Preview::Html);
        let (tx, rx) = async_channel::bounded(32);
        let view = WebView::new(&config, Events::new(tx, &config), window, cx).ok()?;
        let host = Rc::new(window.window_handle());
        let attached = Rc::downgrade(&host);
        let driver = cx.spawn_in(window, async move |preview, cx| {
            let timeout = cx.background_executor().timer(Duration::from_secs(10));
            let mut opening = true;
            futures::pin_mut!(timeout);
            loop {
                let event = if opening {
                    match futures::future::select(Box::pin(rx.recv()), &mut timeout).await {
                        futures::future::Either::Left((Ok(event), _)) => event,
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
        Some(Self {
            host,
            view,
            ready: false,
            applied: 0,
            _driver: driver,
        })
    }

    pub(super) fn apply(&mut self, document: &str, revision: u64) -> bool {
        if self.ready && revision != self.applied {
            if self.view.load_preview(document).is_err() {
                return false;
            }
            self.applied = revision;
        }
        true
    }

    pub(super) fn element(&self, _: &mut Window, cx: &Context<HtmlPreview>) -> AnyElement {
        self.view.element(cx, Rc::downgrade(&self.host))
    }
}

impl HtmlPreview {
    fn on_preview_event(&mut self, event: Event, _window: &mut Window, cx: &mut Context<Self>) {
        match event {
            Event::Ready => {
                if let Some(surface) = self.surface.as_mut() {
                    surface.ready = true;
                    cx.notify();
                }
            }
            Event::Failed(_) => self.unsupported(cx),
            #[cfg(target_os = "windows")]
            Event::Cancelled => self.unsupported(cx),
            #[cfg(not(target_os = "macos"))]
            Event::Key(crate::platform::keys::Shortcut::Desktop(stroke)) if !self.covered => {
                _window.defer(cx, move |window, cx| {
                    window.dispatch_keystroke(stroke, cx);
                });
            }
            _ => {}
        }
    }
}
