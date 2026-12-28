mod canvas;
mod device;
mod fitted;
mod frame;
mod frames;
mod kind;
mod load;
#[cfg(any(not(target_os = "macos"), test))]
mod local;
mod model;
#[cfg(any(not(target_os = "macos"), test))]
mod pdf;
mod pdf_key;
mod picture;
#[cfg(target_os = "macos")]
mod snapshot;
mod video;
mod zoom;

#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;
#[cfg(not(target_os = "macos"))]
#[path = "system.rs"]
mod platform;

pub use device::DeviceFile;
pub use frame::check_frame_image;
pub use frames::VideoFrame;
pub use kind::{Kind, typed_name};
pub use load::{Request, bytes, fetch, inline, png_poster, poster_url, thumbnail};
pub use model::{ModelCapture, ModelFactory, ModelImage, ModelPoster, ModelSurface, ModelTask};
#[cfg(any(target_os = "linux", windows))]
pub use pdf::run_pdf_worker;
pub use picture::{raster, vector};
#[cfg(not(target_os = "macos"))]
pub use platform::Capture;
#[cfg(target_os = "macos")]
pub use snapshot::Capture;
pub use video::Time as VideoTime;

use crate::widgets::{button, hint};
use desktop_core::Client;
use desktop_ui::{Spinner, column, run_in};
use gpui::{prelude::*, *};
use gpui_component::Sizable;
use gpui_kit_assets::IconName as I;
use load::Loaded;
use std::sync::Arc;
use zoom::Zoom;

pub struct Snapshot {
    pub image: Arc<RenderImage>,
    pub context: String,
    pub video: Option<VideoFrame>,
}

pub struct Viewer {
    source: Source,
    request: Request,
    phase: Phase,
    poster: Option<Arc<RenderImage>>,
    focus: FocusHandle,
    zoom: Zoom,
    fitted: fitted::Fitted,
    obstructed: bool,
}

#[derive(Clone)]
enum Source {
    Server(Client),
    Original(Client),
    Device(DeviceFile),
}

enum Phase {
    Loading {
        _task: Task<()>,
    },
    Picture {
        image: Arc<RenderImage>,
        frame_bytes: Option<u64>,
    },
    Model(Box<dyn ModelSurface>, Option<model::Asset>),
    Mesh(model::Software),
    Native(platform::View),
    #[cfg(not(target_os = "macos"))]
    Pdf(Box<pdf::Document>),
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
        let phase = Phase::Picture {
            image,
            frame_bytes: None,
        };
        Self::with_phase(Source::Server(client), request, phase, cx)
    }

    fn with_phase(source: Source, request: Request, phase: Phase, cx: &mut Context<Self>) -> Self {
        cx.on_release(|viewer, cx| {
            viewer.fitted.discard(cx);
            if let Phase::Mesh(scene) = &viewer.phase {
                cx.drop_image(scene.image.clone(), None);
            }
            if let Phase::Picture { image, .. } = &viewer.phase {
                cx.drop_image(image.clone(), None);
            }
            #[cfg(not(target_os = "macos"))]
            if let Phase::Pdf(doc) = &mut viewer.phase {
                doc.evict(&[], cx);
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
            fitted: fitted::Fitted::default(),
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
                    Loaded::Picture(image) => Ok(Phase::Picture {
                        image,
                        frame_bytes: None,
                    }),
                    Loaded::FrameImage { image, bytes } => Ok(Phase::Picture {
                        image,
                        frame_bytes: Some(bytes),
                    }),
                    Loaded::Model(asset) => asset.present(window, cx),
                    #[cfg(not(target_os = "macos"))]
                    Loaded::Local(file) if kind == Kind::Pdf => {
                        Ok(Phase::Pdf(pdf::Document::open(file, cx)))
                    }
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
        if (!cfg!(target_os = "macos") || self.request.kind == Kind::Model)
            && self.obstructed != open
        {
            self.obstructed = open;
            cx.notify();
        }
    }

    pub fn loaded(&self) -> bool {
        #[cfg(not(target_os = "macos"))]
        if let Phase::Pdf(doc) = &self.phase {
            return doc.loaded();
        }
        matches!(self.phase, Phase::Picture { .. })
            || matches!(self.phase, Phase::Native(_))
            || matches!(self.phase, Phase::Mesh(_))
            || matches!(&self.phase, Phase::Model(view, _) if view.ready())
    }

    pub fn loading(&self) -> bool {
        if let Phase::Model(view, _) = &self.phase {
            return !view.ready() && view.failure().is_none();
        }
        #[cfg(not(target_os = "macos"))]
        if let Phase::Pdf(doc) = &self.phase {
            return doc.loading();
        }
        matches!(self.phase, Phase::Loading { .. })
    }

    pub fn image(&self) -> Option<Arc<RenderImage>> {
        match &self.phase {
            Phase::Picture { image, .. } => Some(image.clone()),
            _ => None,
        }
    }

    pub fn markup_kind(&self) -> Option<Kind> {
        match &self.phase {
            Phase::Picture { .. } if self.request.kind.is_picture() => Some(self.request.kind),
            Phase::Model(view, _) if view.ready() => Some(Kind::Model),
            Phase::Mesh(_) => Some(Kind::Model),
            Phase::Native(view) if view.can_capture() => Some(self.request.kind),
            #[cfg(not(target_os = "macos"))]
            Phase::Pdf(doc) if !doc.visible_pages().is_empty() => Some(Kind::Pdf),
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
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.check_model(cx);
        #[cfg(not(target_os = "macos"))]
        if let Phase::Pdf(doc) = &mut self.phase {
            doc.prepare(cx);
        }
        let body = match &self.phase {
            Phase::Loading { .. } if self.request.kind.is_picture() => column()
                .size_full()
                .relative()
                .items_center()
                .justify_center()
                .when_some(self.poster.as_ref(), |body, poster| {
                    body.child(
                        img(poster.clone())
                            .size_full()
                            .object_fit(ObjectFit::Contain),
                    )
                })
                .child(
                    div()
                        .when(self.poster.is_some(), |spinner| {
                            spinner.absolute().bottom(px(16.))
                        })
                        .child(Spinner::new().small()),
                )
                .into_any_element(),
            Phase::Loading { .. } => match &self.poster {
                Some(poster) => img(poster.clone())
                    .size_full()
                    .object_fit(ObjectFit::Contain)
                    .into_any_element(),
                None => self.status(None, cx).into_any_element(),
            },
            Phase::Failed(message) => self.status(Some(message), cx).into_any_element(),
            Phase::Native(_) | Phase::Model(..) if self.obstructed => {
                div().size_full().into_any_element()
            }
            Phase::Mesh(scene) => scene.element(cx),
            Phase::Model(view, _) => match view.failure() {
                Some(error) => self.status(Some(error), cx).into_any_element(),
                None => view.element(cx),
            },
            Phase::Native(view) => view.element(cx),
            #[cfg(not(target_os = "macos"))]
            Phase::Pdf(doc) => doc.element(self, cx),
            Phase::Picture { image, .. } => self.picture(image.clone(), window.scale_factor(), cx),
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
