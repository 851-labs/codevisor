use desktop_browser::{HtmlPreview, ModelPreview};
use desktop_inspector::{HtmlPreviewFactory, preview};
use gpui::{AnyElement, App, Entity, SharedString, prelude::*};

pub(super) fn install(cx: &mut App) {
    cx.set_global(HtmlPreviewFactory(|source, workspace, open, cx| {
        Box::new(EditorPreview(cx.new(|cx| {
            HtmlPreview::new(source, workspace, move |href, _, cx| open(href, cx), cx)
        })))
    }));
    cx.set_global(preview::ModelFactory(|format, bytes, window, cx| {
        let model = ModelPreview::new(format, bytes, window, cx)?;
        Ok(Box::new(Model(model)))
    }));
}

struct Model(ModelPreview);

impl preview::ModelSurface for Model {
    fn element(&self, cx: &App) -> AnyElement {
        self.0.element(cx)
    }

    fn ready(&self) -> bool {
        self.0.ready()
    }

    fn failure(&self) -> Option<&'static str> {
        self.0.failure()
    }

    fn capture(&self) -> preview::ModelImage {
        Box::pin(self.0.capture())
    }

    fn show_marks(&self, png: &[u8]) -> preview::ModelTask<()> {
        Box::pin(self.0.show_marks(png))
    }

    fn clear_marks(&self) {
        self.0.clear_marks();
    }
}

struct EditorPreview(Entity<HtmlPreview>);

impl desktop_inspector::HtmlPreview for EditorPreview {
    fn element(&self) -> AnyElement {
        self.0.clone().into_any_element()
    }

    fn set_source(&self, source: SharedString, cx: &mut App) {
        self.0.update(cx, |view, cx| view.set_source(source, cx));
    }

    fn cover(&self, covered: bool, cx: &mut App) {
        self.0.update(cx, |view, cx| view.cover(covered, cx));
    }
}
