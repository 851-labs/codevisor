use super::Markup;
use desktop_media::preview;
use gpui::{AnyElement, Context, RenderImage, Window, prelude::*};
use std::sync::Arc;

pub(super) enum Source {
    Image(Arc<RenderImage>),
    Native(preview::Capture),
    Model(preview::ModelCapture),
}

pub(super) enum Background {
    Image(Arc<RenderImage>),
    Loading { _task: gpui::Task<()> },
    Captured(preview::Snapshot),
    Unavailable,
}

impl Source {
    pub fn select(viewer: &preview::Viewer, page: Option<u32>) -> Option<Self> {
        if let Some(image) = viewer.image() {
            return page.is_none().then_some(Self::Image(image));
        }
        if page.is_none()
            && let Some(capture) = viewer.capture_model()
        {
            return Some(Self::Model(capture));
        }
        viewer.capture(page).map(Self::Native)
    }

    pub fn load(self, window: &mut Window, cx: &mut Context<Markup>) -> Background {
        match self {
            Self::Image(image) => Background::Image(image),
            Self::Native(capture) => Self::load_capture(capture.render(), window, cx),
            Self::Model(capture) => Self::load_capture(capture.render(), window, cx),
        }
    }

    fn load_capture(
        capture: impl Future<Output = anyhow::Result<preview::Snapshot>> + Send + 'static,
        window: &mut Window,
        cx: &mut Context<Markup>,
    ) -> Background {
        cx.on_release(|editor, cx| {
            if let Background::Captured(snapshot) = &editor.background {
                cx.drop_image(snapshot.image.clone(), None);
            }
        })
        .detach();
        let task = desktop_ui::run_in(window, cx, capture, |editor, result, _window, cx| {
            if !matches!(editor.background, Background::Loading { .. }) {
                return;
            }
            editor.background = match result {
                Ok(snapshot) if editor.active_add(cx).is_some() => {
                    #[cfg(target_os = "macos")]
                    if let Some(frame) = &snapshot.video {
                        editor.scrubber = Some(super::scrubber::Scrubber::new(frame, _window, cx));
                    }
                    Background::Captured(snapshot)
                }
                _ => Background::Unavailable,
            };
        });
        Background::Loading { _task: task }
    }
}

impl Background {
    pub fn image(&self) -> Option<&Arc<RenderImage>> {
        match self {
            Self::Image(image) => Some(image),
            Self::Captured(snapshot) => Some(&snapshot.image),
            _ => None,
        }
    }

    pub fn context(&self) -> Option<&str> {
        match self {
            Self::Captured(snapshot) => Some(&snapshot.context),
            _ => None,
        }
    }
}

impl Markup {
    pub(super) fn surface(&self, cx: &Context<Self>) -> AnyElement {
        if let Some(scene) = self.moving_view() {
            return scene.into_any_element();
        }
        if self.model_busy() {
            return desktop_ui::column()
                .size_full()
                .items_center()
                .justify_center()
                .child(gpui_component::spinner::Spinner::new())
                .into_any_element();
        }
        if let Some(image) = self.background.image() {
            return self.canvas(image.clone(), cx).into_any_element();
        }
        let status = match self.background {
            Background::Loading { .. } => {
                gpui_component::spinner::Spinner::new().into_any_element()
            }
            _ => desktop_ui::muted(
                "Couldn’t capture this preview. Cancel to return to the file.",
                cx,
            )
            .into_any_element(),
        };
        desktop_ui::column()
            .size_full()
            .items_center()
            .justify_center()
            .child(status)
            .into_any_element()
    }
}
