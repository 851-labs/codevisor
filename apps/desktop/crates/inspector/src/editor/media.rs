use super::{buffer::SharedBuffer, *};
use crate::{document::Snapshot, paths};
use anyhow::{Context as _, ensure};

pub trait HtmlPreview {
    fn element(&self) -> AnyElement;
    fn set_source(&self, source: SharedString, cx: &mut App);
    fn cover(&self, covered: bool, cx: &mut App);
}

type Follow = Box<dyn Fn(&str, &mut App)>;
type CreatePreview = fn(SharedString, bool, Follow, &mut App) -> Box<dyn HtmlPreview>;
pub struct HtmlPreviewFactory(pub CreatePreview);

impl Global for HtmlPreviewFactory {}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Preview {
    Media(Kind),
    Markdown,
    Html,
}

impl Preview {
    pub(super) fn document(name: &str) -> Option<Self> {
        match paths::extension(name).as_str() {
            "md" | "mdx" | "markdown" => Some(Self::Markdown),
            "html" | "htm" => Some(Self::Html),
            _ => None,
        }
    }

    fn for_snapshot(name: &str, base: &Snapshot, enabled: bool) -> Option<Self> {
        let document = Self::document(name);
        if document == Some(Self::Html) {
            return (enabled && base.content.is_some()).then_some(Self::Html);
        }
        if base.content.is_none() {
            return Kind::binary(name).map(Self::Media);
        }
        if !enabled {
            return None;
        }
        if document.is_none()
            && let Some(kind) = Kind::media(name).filter(|kind| kind.supports_source())
        {
            return Some(Self::Media(kind));
        }
        document
    }
}

fn changed_html(content: &SharedBuffer, shown: &SharedString) -> Option<SharedString> {
    (content.text != shown.as_str()).then(|| content.text.to_string().into())
}

fn markdown_ready(
    content: &SharedBuffer,
    path: &str,
    applied: Option<u64>,
) -> anyhow::Result<bool> {
    ensure!(
        content.buffer.issue.is_none(),
        "Could not load the Markdown file."
    );
    let base = content
        .buffer
        .base
        .as_deref()
        .context("Missing Markdown document.")?;
    ensure!(
        base.path == path && Preview::for_snapshot(path, base, true) == Some(Preview::Markdown),
        "Expected the requested Markdown text document."
    );
    Ok(applied == Some(content.revision))
}

pub(super) enum Rendered {
    Media(Entity<Viewer>),
    Markdown(Entity<markup::Markup>),
    Html {
        path: String,
        view: Box<dyn HtmlPreview>,
        source: SharedString,
    },
}

impl Rendered {
    pub fn element(&self) -> AnyElement {
        match self {
            Self::Media(viewer) => viewer.clone().into_any_element(),
            Self::Markdown(markup) => markup.clone().into_any_element(),
            Self::Html { view, .. } => view.element(),
        }
    }

    fn cover(&self, covered: bool, cx: &mut App) {
        match self {
            Self::Media(view) => view.update(cx, |view, cx| view.cover(covered, cx)),
            Self::Html { view, .. } => view.cover(covered, cx),
            Self::Markdown(_) => {}
        }
    }
}

impl Source {
    pub(crate) fn prepare_markdown_frame(
        &mut self,
        path: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> anyhow::Result<bool> {
        let doc = self.document.read(cx);
        if doc.loading.is_some() || !markdown_ready(&doc.content, path, self.applied)? {
            return Ok(false);
        }
        ensure!(
            self.location.path == path && self.can_find(cx),
            "The Markdown editor is unavailable."
        );
        if !self.focus.is_rendered(window) {
            return Ok(false);
        }

        let activating = !self.preview;
        if activating {
            self.reveal(None, true, window, cx);
        }
        ensure!(
            self.preview && matches!(self.viewer, Some(Rendered::Markdown(_))),
            "The editor could not show the Markdown preview."
        );
        let size = self.markup_scroll.bounds().size;
        Ok(!activating && size.width > px(0.) && size.height > px(0.))
    }

    pub fn cover_media(&mut self, open: bool, cx: &mut App) {
        self.covered = open;
        if let Some(viewer) = &self.viewer {
            viewer.cover(open, cx);
        }
    }

    fn set_viewer(&mut self, viewer: Rendered, cx: &mut Context<Self>) {
        if self.covered {
            viewer.cover(true, cx);
        }
        self.viewer = Some(viewer);
        cx.notify();
    }

    pub(super) fn show_media(&mut self, kind: Kind, window: &mut Window, cx: &mut Context<Self>) {
        let request = Request {
            name: self.location.name().to_owned(),
            url: self.location.url(),
            kind,
            size: self.buffer(cx).base.as_ref().map(|s| s.size),
            text: (kind.supports_source() && self.has_text(cx))
                .then(|| self.editor.read(cx).text().clone()),
        };
        let viewer = cx.new(|cx| Viewer::new(self.client.clone(), request, window, cx));
        cx.observe(&viewer, |_, viewer, cx| {
            if viewer.read(cx).loaded() {
                cx.notify();
            }
        })
        .detach();
        self.set_viewer(Rendered::Media(viewer), cx);
    }

    fn show_html(&mut self, cx: &mut Context<Self>) {
        let content = &self.document.read(cx).content;
        if let Some(Rendered::Html { path, view, source }) = &mut self.viewer
            && path == &self.location.path
        {
            if let Some(next) = changed_html(content, source) {
                *source = next;
                view.set_source(source.clone(), cx);
            }
            return;
        }
        let Some(&HtmlPreviewFactory(create)) = cx.try_global() else {
            self.preview = false;
            self.viewer = None;
            return;
        };
        let source: SharedString = content.text.to_string().into();
        let owner = cx.weak_entity();
        let path = self.location.path.clone();
        let open = Box::new(move |href: &str, cx: &mut App| {
            let _ = owner.update(cx, |this, cx| {
                if this.location.path == path
                    && this.preview
                    && this.current_page(cx)
                    && matches!(this.viewer, Some(Rendered::Html { .. }))
                {
                    this.follow_html(href, cx);
                }
            });
        });
        let view = create(source.clone(), !self.location.saved(), open, cx);
        self.set_viewer(
            Rendered::Html {
                path: self.location.path.clone(),
                view,
                source,
            },
            cx,
        );
    }

    fn follow_html(&self, href: &str, cx: &mut Context<Self>) {
        if self.lightbox.is_some() {
            self.lightbox_link(
                desktop_media::document::PageLink::Open(href.to_owned().into()),
                cx,
            );
        } else if href.starts_with("mailto:") {
            cx.open_url(href);
        } else if paths::web_url(href) {
            cx.emit(InspectorEvent::OpenUrl(href.to_owned()));
        } else if !self.location.saved()
            && let Some(route) = links::route(&self.location, href)
        {
            cx.emit(route);
        }
    }

    pub(super) fn update_media(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let doc = self.document.read(cx);
        let preview = match doc.content.buffer.base.as_deref() {
            Some(base) => Preview::for_snapshot(self.location.name(), base, self.preview),
            None => doc.media().map(Preview::Media),
        };
        match preview {
            Some(Preview::Html) => self.show_html(cx),
            Some(Preview::Markdown) => {
                self.viewer = Some(Rendered::Markdown(markup::Markup::new(self, cx)));
            }
            Some(Preview::Media(kind)) => self.show_media(kind, window, cx),
            None => self.viewer = None,
        }
    }

    pub(super) fn toggle_preview(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.interrupt_find(window, cx);
        self.preview = !self.preview;
        self.show_line = false;
        self.update_media(window, cx);
        self.resume_focus(window, cx);
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::{Issue, Kind, Preview, SharedBuffer, Snapshot, changed_html, markdown_ready};
    use gpui::SharedString;
    use gpui_component::input::Rope;

    fn snapshot(version: &str, text: Option<&str>) -> Snapshot {
        Snapshot {
            path: "/repo/index.html".into(),
            content: text.map(str::to_owned),
            size: text.map_or(0, str::len) as u64,
            version: version.into(),
            writable: true,
            reason: None,
        }
    }

    #[test]
    fn markdown_frames_require_the_current_text_revision_and_reject_failed_reloads() {
        let path = "/repo/note.MDX";
        let mut file = SharedBuffer::default();
        let mut first = snapshot("1", Some(""));
        first.path = path.into();
        first.writable = false;
        file.receive(None, Ok(Some(first)), false);
        assert!(!markdown_ready(&file, path, None).unwrap());
        let applied = Some(file.revision);
        assert!(markdown_ready(&file, path, applied).unwrap());
        assert!(markdown_ready(&file, "/repo/other.md", applied).is_err());

        let mut next = snapshot("2", Some("# Updated"));
        next.path = path.into();
        file.receive(file.buffer.version(), Ok(Some(next)), false);
        assert!(!markdown_ready(&file, path, applied).unwrap());
        let applied = Some(file.revision);
        assert!(markdown_ready(&file, path, applied).unwrap());
        file.receive(file.buffer.version(), Err(Issue::Missing), false);
        assert!(markdown_ready(&file, path, applied).is_err());
    }

    #[test]
    fn html_requires_text_and_never_uses_markdown_or_binary_preview() {
        let text = snapshot("1", Some(""));
        let binary = snapshot("2", None);
        for name in ["index.html", "page.HtM"] {
            assert_eq!(
                Preview::for_snapshot(name, &text, true),
                Some(Preview::Html)
            );
            assert_eq!(Preview::for_snapshot(name, &text, false), None);
            assert_eq!(Preview::for_snapshot(name, &binary, true), None);
            assert_eq!(Preview::for_snapshot(name, &binary, false), None);
        }
        for (name, expected) in [
            ("index.md", Some(Preview::Markdown)),
            ("index.html.txt", None),
            ("icon.svg", Some(Preview::Media(Kind::Svg))),
            ("part.obj", Some(Preview::Media(Kind::Model))),
        ] {
            assert_eq!(Preview::for_snapshot(name, &text, true), expected, "{name}");
        }
        assert_eq!(
            Preview::for_snapshot("report.pdf", &binary, false),
            Some(Preview::Media(Kind::Pdf))
        );
    }

    #[test]
    fn html_updates_use_unsaved_text_and_skip_identical_revisions() {
        let mut file = SharedBuffer::default();
        file.receive(None, Ok(Some(snapshot("1", Some("<p>disk</p>")))), false);
        let shown = SharedString::from("<p>disk</p>");
        let draft = "---\ntitle: Draft\n---\n<p>λ</p>";
        file.edit(Rope::from(draft), &[]);
        let shown = changed_html(&file, &shown).unwrap();
        assert_eq!(shown, draft);
        file.edit(Rope::from(draft), &[]);
        assert_eq!(changed_html(&file, &shown), None);

        file.receive(
            file.buffer.version(),
            Ok(Some(snapshot("2", Some(draft)))),
            false,
        );
        assert_eq!(changed_html(&file, &shown), None);
        file.receive(
            file.buffer.version(),
            Ok(Some(snapshot("3", Some("<p>external</p>")))),
            false,
        );
        assert_eq!(changed_html(&file, &shown).unwrap(), "<p>external</p>");
    }
}
