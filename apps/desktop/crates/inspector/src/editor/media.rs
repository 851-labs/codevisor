use super::*;

pub(super) enum Rendered {
    Media(Entity<Viewer>),
    Document(Entity<markup::Markup>),
}

impl Rendered {
    pub fn element(&self) -> AnyElement {
        match self {
            Self::Media(viewer) => viewer.clone().into_any_element(),
            Self::Document(markup) => markup.clone().into_any_element(),
        }
    }
}

impl Source {
    pub fn cover_media(&mut self, open: bool, cx: &mut App) {
        self.covered = open;
        if let Some(Rendered::Media(viewer)) = &self.viewer {
            viewer.update(cx, |viewer, cx| viewer.cover(open, cx));
        }
    }

    pub(super) fn show_media(&mut self, kind: Kind, window: &mut Window, cx: &mut Context<Self>) {
        let request = Request {
            name: self.location.name().to_owned(),
            url: self.location.url(),
            kind,
            size: self.buffer(cx).base.as_ref().map(|s| s.size),
            svg: (kind == Kind::Svg && self.has_text(cx))
                .then(|| self.editor.read(cx).text().clone()),
        };
        let viewer = cx.new(|cx| Viewer::new(self.client.clone(), request, window, cx));
        cx.observe(&viewer, |_, viewer, cx| {
            if viewer.read(cx).loaded() {
                cx.notify();
            }
        })
        .detach();
        if self.covered {
            viewer.update(cx, |viewer, cx| viewer.cover(true, cx));
        }
        self.viewer = Some(Rendered::Media(viewer));
        cx.notify();
    }

    pub(super) fn update_media(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.viewer = None;
        if self.buffer(cx).base.is_none() {
            if let Some(kind) = self.document.read(cx).media() {
                self.show_media(kind, window, cx);
            }
            return;
        }
        if self.has_text(cx) {
            if self.preview && self.kind == Some(Kind::Svg) {
                self.show_media(Kind::Svg, window, cx);
            } else if self.preview && links::has_markup(self.location.name()) {
                self.viewer = Some(Rendered::Document(markup::Markup::new(self, cx)));
            }
        } else if let Some(kind) = Kind::binary(self.location.name()) {
            self.show_media(kind, window, cx);
        }
    }

    pub(super) fn toggle_preview(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.preview = !self.preview;
        self.show_line = false;
        self.update_media(window, cx);
        self.focus(window, cx);
        cx.notify();
    }
}
