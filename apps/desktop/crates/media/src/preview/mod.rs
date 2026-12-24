mod canvas;
mod device;
mod kind;
mod load;
#[cfg(any(not(target_os = "macos"), test))]
mod local;
mod picture;
mod zoom;

#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;
#[cfg(not(target_os = "macos"))]
#[path = "system.rs"]
mod platform;

pub use device::DeviceFile;
pub use kind::{Kind, typed_name};
pub use load::{Request, bytes, fetch, inline, poster_url, thumbnail};
pub use picture::{raster, vector};

use crate::widgets::{button, hint};
use desktop_core::Client;
use desktop_ui::{column, run_in};
use gpui::{prelude::*, *};
use gpui_kit_assets::IconName as I;
use load::Loaded;
use std::sync::Arc;
use zoom::Zoom;

pub struct Viewer {
    source: Source,
    request: Request,
    phase: Phase,
    poster: Option<Arc<RenderImage>>,
    focus: FocusHandle,
    zoom: Zoom,
    obstructed: bool,
}

#[derive(Clone)]
enum Source {
    Server(Client),
    Original(Client),
    Device(DeviceFile),
}

enum Phase {
    Loading { _task: Task<()> },
    Picture(Arc<RenderImage>),
    Native(platform::View),
    Failed(String),
}

impl Viewer {
    pub fn new(
        client: Client,
        request: Request,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::open(Source::Server(client), request, window, cx)
    }

    pub fn from_device(
        file: DeviceFile,
        request: Request,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::open(Source::Device(file), request, window, cx)
    }

    pub fn from_original(
        client: Client,
        request: Request,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::open(Source::Original(client), request, window, cx)
    }

    fn open(source: Source, request: Request, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let phase = Self::load(source.clone(), request.clone(), window, cx);
        Self::with_phase(source, request, phase, cx)
    }

    pub fn from_image(
        client: Client,
        request: Request,
        image: Arc<RenderImage>,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::with_phase(Source::Server(client), request, Phase::Picture(image), cx)
    }

    fn with_phase(source: Source, request: Request, phase: Phase, cx: &mut Context<Self>) -> Self {
        cx.on_release(|viewer, cx| {
            if let Phase::Picture(image) = &viewer.phase {
                cx.drop_image(image.clone(), None);
            }
        })
        .detach();
        Self {
            phase,
            source,
            request,
            poster: None,
            focus: cx.focus_handle().tab_stop(true),
            zoom: Zoom::default(),
            obstructed: false,
        }
    }

    fn load(
        source: Source,
        request: Request,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Phase {
        let kind = request.kind;
        let task = run_in(
            window,
            cx,
            request.load(source),
            move |this, result, window, cx| {
                let phase = result.and_then(|loaded| match loaded {
                    Loaded::Picture(image) => Ok(Phase::Picture(image)),
                    Loaded::Local(file) => {
                        platform::View::new(file, kind, window, cx).map(Phase::Native)
                    }
                });
                this.phase = phase.unwrap_or_else(|err| Phase::Failed(err.to_string()));
            },
        );
        Phase::Loading { _task: task }
    }

    pub fn with_poster(mut self, poster: Option<Arc<RenderImage>>) -> Self {
        self.poster = poster;
        self
    }

    pub fn cover(&mut self, open: bool, cx: &mut Context<Self>) {
        if !cfg!(target_os = "macos") && self.obstructed != open {
            self.obstructed = open;
            cx.notify();
        }
    }

    pub fn loaded(&self) -> bool {
        matches!(self.phase, Phase::Picture(_) | Phase::Native(_))
    }

    pub fn loading(&self) -> bool {
        matches!(self.phase, Phase::Loading { .. })
    }

    pub fn image(&self) -> Option<Arc<RenderImage>> {
        match &self.phase {
            Phase::Picture(image) => Some(image.clone()),
            _ => None,
        }
    }

    pub fn focus(&self, window: &mut Window, cx: &mut App) {
        self.focus.focus(window, cx);
    }

    fn status(&self, message: Option<&str>, cx: &Context<Self>) -> Div {
        let kind = self.request.kind;
        let icon = match kind {
            Kind::Audio => I::Music,
            Kind::Video => I::Video,
            Kind::Image | Kind::Svg => I::Image,
            _ => I::File,
        };
        match message {
            None => hint(kind.loading(), "", icon, cx),
            Some(error) => hint(kind.unavailable(), error.to_owned(), icon, cx).child(
                button("retry-preview", "Try Again", true, cx).on_click(cx.listener(
                    |this, _, window, cx| {
                        this.phase =
                            Self::load(this.source.clone(), this.request.clone(), window, cx);
                        cx.notify();
                    },
                )),
            ),
        }
    }
}

impl Render for Viewer {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let body = match &self.phase {
            Phase::Loading { .. } => match &self.poster {
                Some(poster) => img(poster.clone())
                    .size_full()
                    .object_fit(ObjectFit::Contain)
                    .into_any_element(),
                None => self.status(None, cx).into_any_element(),
            },
            Phase::Failed(message) => self.status(Some(message), cx).into_any_element(),
            Phase::Native(_) if self.obstructed => div().size_full().into_any_element(),
            Phase::Native(view) => view.element(cx),
            Phase::Picture(image) => self.picture(image.clone(), cx),
        };
        column()
            .id("file-preview")
            .size_full()
            .min_h_0()
            .min_w_0()
            .overflow_hidden()
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::scale_key))
            .child(body)
    }
}
