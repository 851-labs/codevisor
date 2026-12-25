mod bridge;

use crate::platform::{Config, Event, Events, Preview, WebView};
use anyhow::Result;
use async_channel::Receiver;
use gpui::{AnyElement, AnyWindowHandle, App, Context, Task, Window};
use std::{cell::Cell, rc::Rc, time::Duration};
use tokio::time::timeout;

pub(crate) const PAGE: &str = include_str!("model/stage.html");
const UNAVAILABLE: &str = "The private 3D viewer is unavailable on this device.";

pub struct ModelPreview {
    host: Rc<AnyWindowHandle>,
    web: Rc<WebView>,
    status: Rc<Cell<State>>,
    _driver: Task<()>,
}

#[derive(Clone, Copy, PartialEq)]
enum State {
    Loading,
    Ready,
    Failed(&'static str),
}

impl ModelPreview {
    pub fn new<T: 'static>(
        format: &str,
        bytes: std::sync::Arc<Vec<u8>>,
        window: &mut Window,
        cx: &mut Context<T>,
    ) -> Result<Self> {
        #[cfg(target_os = "linux")]
        anyhow::ensure!(crate::platform::inline_previews(), "{UNAVAILABLE}");
        let asset = bridge::Asset::new(format, bytes)?;
        let config = Config::Preview(Preview::Model);
        let (tx, rx) = async_channel::bounded(32);
        let web = Rc::new(
            WebView::new(&config, Events::new(tx, &config), window, cx)
                .map_err(|_| anyhow::anyhow!(UNAVAILABLE))?,
        );
        let status = Rc::new(Cell::new(State::Loading));
        let driver = Self::observe(web.clone(), status.clone(), rx, asset, window, cx);
        Ok(Self {
            host: Rc::new(window.window_handle()),
            web,
            status,
            _driver: driver,
        })
    }

    fn observe<T: 'static>(
        web: Rc<WebView>,
        status: Rc<Cell<State>>,
        rx: Receiver<Event>,
        asset: bridge::Asset,
        window: &mut Window,
        cx: &mut Context<T>,
    ) -> Task<()> {
        cx.spawn_in(window, async move |owner, cx| {
            let result = timeout(Duration::from_secs(30), open(&web, &rx, asset)).await;
            let next = match result {
                Ok(Ok(())) => State::Ready,
                Ok(Err(reason)) => State::Failed(reason),
                Err(_) => State::Failed("The 3D model took too long to load."),
            };
            status.set(next);
            if owner.update(cx, |_, cx| cx.notify()).is_err() || next != State::Ready {
                return;
            }
            while let Ok(event) = rx.recv().await {
                match event {
                    Event::Failed(_) | Event::PreviewLoaded(_) => break,
                    #[cfg(target_os = "windows")]
                    Event::Cancelled => break,
                    #[cfg(not(target_os = "macos"))]
                    Event::Key(crate::platform::keys::Shortcut::Desktop(stroke)) => {
                        let _ = cx.update(|window, cx| {
                            window.defer(cx, move |window, cx| {
                                window.dispatch_keystroke(stroke, cx);
                            });
                        });
                    }
                    _ => {}
                }
            }
            status.set(State::Failed(UNAVAILABLE));
            let _ = owner.update(cx, |_, cx| cx.notify());
        })
    }

    pub fn ready(&self) -> bool {
        self.status.get() == State::Ready
    }

    pub fn failure(&self) -> Option<&'static str> {
        match self.status.get() {
            State::Failed(error) => Some(error),
            _ => None,
        }
    }

    pub fn element(&self, cx: &App) -> AnyElement {
        self.web.element(cx, Rc::downgrade(&self.host))
    }

    pub fn show_marks(&self, png: &[u8]) -> impl Future<Output = Result<()>> + Send + 'static {
        let apply = bridge::show_marks(&self.web, png);
        async move { timeout(Duration::from_secs(5), apply).await? }
    }

    pub fn clear_marks(&self) {
        bridge::clear_marks(&self.web);
    }

    pub fn capture(&self) -> impl Future<Output = Result<Vec<u8>>> + Send + 'static {
        let frame = self.ready().then(|| bridge::capture(&self.web));
        async move {
            let Some(frame) = frame else {
                anyhow::bail!("{UNAVAILABLE}")
            };
            timeout(Duration::from_secs(10), frame).await?
        }
    }
}

async fn open(
    web: &WebView,
    rx: &Receiver<Event>,
    asset: bridge::Asset,
) -> Result<(), &'static str> {
    let mut sent = false;
    while let Ok(event) = rx.recv().await {
        match event {
            Event::Ready if !sent => {
                web.load_preview(PAGE).map_err(|_| UNAVAILABLE)?;
                sent = true;
            }
            Event::PreviewLoaded(Preview::Model) if sent => return asset.show(web).await,
            Event::Failed(_) => break,
            #[cfg(target_os = "windows")]
            Event::Cancelled => break,
            _ => {}
        }
    }
    Err(UNAVAILABLE)
}
