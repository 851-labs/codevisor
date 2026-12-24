use desktop_browser::HtmlPreview;
use desktop_inspector::HtmlPreviewFactory;
use gpui::{AnyElement, App, Entity, SharedString, prelude::*};

pub(super) fn install(cx: &mut App) {
    cx.set_global(HtmlPreviewFactory(|source, cx| {
        Box::new(EditorPreview(cx.new(|cx| HtmlPreview::new(source, cx))))
    }));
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
