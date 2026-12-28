use super::{Phase, Viewer};
use crate::{
    TranscriptPane,
    attachment::{File, Preview, language},
    markdown, pictures,
};
use desktop_media::preview::Kind;
use desktop_ui::{column, muted};
use gpui::{
    AnyElement, App, Context, Entity, ScrollHandle, SharedString, Window, div, prelude::*, px,
};
use gpui_base::{ElementExt, TextSelection};
use gpui_component::{
    ActiveTheme,
    input::{Editor, EditorState},
    text::TextView,
};
use gpui_kit_assets::IconName as I;
use std::{collections::VecDeque, time::Duration};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Format {
    Markdown,
    Html,
    Svg,
}

fn format(file: &File) -> Option<Format> {
    if file.preview == Preview::Media(Kind::Svg) {
        return Some(Format::Svg);
    }
    if file.preview != Preview::Text {
        return None;
    }
    match file.name.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "md" | "markdown" | "mdx" => Some(Format::Markdown),
        "html" | "htm" => Some(Format::Html),
        _ => None,
    }
}

#[derive(Clone)]
pub(super) struct Document {
    text: SharedString,
    editor: Entity<EditorState>,
    scroll: ScrollHandle,
    pub(super) html: Option<Entity<desktop_browser::HtmlPreview>>,
}

impl Document {
    pub(super) fn load(
        client: desktop_core::Client,
        file: File,
        window: &mut Window,
        cx: &mut Context<TranscriptPane>,
    ) -> Phase {
        let work = async move {
            tokio::time::timeout(Duration::from_secs(30), file.document(&client)).await?
        };
        let task = desktop_ui::run_in(window, cx, work, |pane, result, window, cx| {
            if let Some(viewer) = pane.media.viewer.as_mut() {
                viewer.phase = match result {
                    Ok(text) => Phase::Text(Self::new(text, viewer.group.current(), window, cx)),
                    Err(error) => Phase::Failed(error.to_string()),
                };
            }
        });
        Phase::Loading { _task: task }
    }

    fn new(
        text: SharedString,
        file: &File,
        window: &mut Window,
        cx: &mut Context<TranscriptPane>,
    ) -> Self {
        let editor = cx.new(|cx| {
            let mut state = EditorState::new(window, cx)
                .language(language(&file.name).to_owned())
                .line_number(true)
                .soft_wrap(false)
                .searchable(true)
                .default_value(text.clone());
            if let Some(line) = file.line {
                let offset = line_offset(&text, line);
                state.set_selected_range(offset..offset, cx);
            }
            state
        });
        let html = (format(file) == Some(Format::Html) && !text.is_empty()).then(|| {
            let owner = cx.weak_entity();
            let id = editor.entity_id();
            let workspace = matches!(file.source, pictures::Source::Path { .. });
            let open = move |href: &str, window: &mut Window, cx: &mut App| {
                let link = desktop_media::document::PageLink::Open(href.to_owned().into());
                let _ = owner.update(cx, |pane, cx| {
                    pane.follow_document(id, &link, window, cx);
                });
            };
            cx.new(|cx| desktop_browser::HtmlPreview::new(text.clone(), workspace, open, cx))
        });
        Self {
            html,
            text,
            editor,
            scroll: ScrollHandle::new(),
        }
    }
}

#[derive(Default)]
pub(super) struct Pages(VecDeque<(usize, bool, Phase)>);

impl Pages {
    pub(super) fn save(&mut self, index: usize, source: bool, phase: &Phase) {
        let cached = match phase {
            Phase::Text(document) => Phase::Text(document.clone()),
            Phase::Workspace(page) => Phase::Workspace(page.clone()),
            _ => return,
        };
        self.0.push_front((index, source, cached));
        self.0.truncate(4);
    }

    pub(super) fn take(&mut self, index: usize) -> Option<(bool, Phase)> {
        let position = self.0.iter().position(|page| page.0 == index)?;
        self.0
            .remove(position)
            .map(|(_, source, document)| (source, document))
    }
}

fn line_offset(text: &str, line: u32) -> usize {
    if line <= 1 {
        return 0;
    }
    text.match_indices('\n')
        .nth((line - 2) as usize)
        .map_or(text.len(), |(i, _)| i + 1)
}

impl Viewer {
    pub(super) fn html_file(&self) -> bool {
        format(self.group.current()) == Some(Format::Html)
    }

    pub(super) fn source_toggle(&self, cx: &App) -> Option<(&'static str, I)> {
        let show_source = if let Some(page) = self.page() {
            let state = page.read(cx).state;
            if state.editing {
                return None;
            }
            !state.preview?
        } else {
            self.source_toggle_format()?;
            self.show_source
        };
        Some(if show_source {
            ("Show Preview", I::Eye)
        } else {
            ("Show Source", I::Code)
        })
    }

    fn source_toggle_format(&self) -> Option<Format> {
        let kind = format(self.group.current())?;
        match kind {
            Format::Svg => Some(kind),
            Format::Html | Format::Markdown => matches!(self.phase, Phase::Text(_)).then_some(kind),
        }
    }

    pub(crate) fn selected_text(&self, window: &mut Window, cx: &mut App) -> Option<String> {
        let Phase::Text(document) = &self.phase else {
            return None;
        };
        if self.show_source || format(self.group.current()).is_none() {
            let editor = document.editor.read(cx);
            return (!editor.selected_range().is_empty())
                .then(|| editor.selected_text().to_string());
        }
        TextSelection::has_selection(window, cx).then(|| TextSelection::selected_text(window, cx))
    }
}

impl TranscriptPane {
    pub(super) fn toggle_source(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(viewer) = self.media.viewer.as_mut() else {
            return;
        };
        if let Some(page) = viewer.page() {
            page.update(cx, |_, cx| {
                cx.emit(desktop_media::document::PageAction::TogglePreview)
            });
            return;
        }
        let Some(kind) = viewer.source_toggle_format() else {
            return;
        };
        viewer.show_source = !viewer.show_source;
        if kind == Format::Svg {
            self.step_viewer(0, window, cx);
        } else {
            TextSelection::clear(window, cx);
            window.focus(&viewer.focus, cx);
            cx.notify();
        }
    }

    fn follow_document(
        &mut self,
        editor: gpui::EntityId,
        link: &desktop_media::document::PageLink,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(viewer) = self.media.viewer.as_ref()
            && matches!(&viewer.phase,Phase::Text(doc) if doc.editor.entity_id()==editor)
            && !viewer.show_source
            && viewer.markup.is_none()
        {
            self.document_link(link, window, cx);
        }
    }

    pub(super) fn document_preview(
        &self,
        viewer: &Viewer,
        document: &Document,
        cx: &Context<Self>,
    ) -> AnyElement {
        let file = viewer.group.current();
        if document.text.is_empty() {
            return muted("Empty file", cx).into_any_element();
        }
        let rendered = if viewer.show_source {
            None
        } else {
            format(file)
        };
        let id = ("rendered-document", viewer.group.index());
        let view = match rendered {
            Some(Format::Html) => {
                return document.html.as_ref().map_or_else(
                    || muted("HTML preview unavailable.", cx).into_any_element(),
                    |html| html.clone().into_any_element(),
                );
            }
            Some(Format::Markdown) => {
                let body = desktop_media::document::markdown_body(&document.text);
                let body = if body.len() == document.text.len() {
                    document.text.clone()
                } else {
                    body.to_owned().into()
                };
                TextView::markdown(id, body)
            }
            _ => {
                return Editor::new(&document.editor)
                    .appearance(false)
                    .bordered(false)
                    .readonly(true)
                    .aria_label(file.name.clone())
                    .font_family(cx.theme().mono_font_family.clone())
                    .text_size(px(13.))
                    .size_full()
                    .into_any_element();
            }
        };
        let thumbnails = self.media.thumbnails.clone();
        let source = file.source.clone();
        let editor = document.editor.entity_id();
        let owner = cx.weak_entity();
        let view = view
            .selectable(true)
            .scrollable(false)
            .code_block_actions(|block, _, cx| markdown::copy_button(block.code(), cx))
            .image_source(move |uri| pictures::document_image(&thumbnails, &source, uri.as_ref()))
            .on_link_click(move |url, event, window, cx| {
                let Some(link) = desktop_media::document::PageLink::from_click(url, event) else {
                    return;
                };
                let _ = owner.update(cx, |pane, cx| {
                    pane.follow_document(editor, &link, window, cx);
                });
            });
        div()
            .id(("document-viewport", viewer.group.index()))
            .size_full()
            .track_scroll(&document.scroll)
            .overflow_y_scroll()
            .child(
                column()
                    .w_full()
                    .items_center()
                    .p(px(28.))
                    .child(div().w_full().max_w(px(860.)).child(view)),
            )
            .contain_text_selection("lightbox-document")
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_jump_to_a_utf8_boundary_and_clamp_beyond_the_document() {
        let text = "🦐\r\nhello\nworld";
        assert_eq!(&text[line_offset(text, 2)..], "hello\nworld");
        assert_eq!(&text[line_offset(text, 3)..], "world");
        assert_eq!(line_offset(text, 0), 0);
        assert_eq!(line_offset(text, u32::MAX), text.len());
    }
}

#[cfg(all(test, feature = "ui-frames"))]
mod source_tests {
    use super::*;
    use crate::{Attachment, attachment_group::Group};
    use gpui::{Task, TestAppContext};

    fn with_pane(
        check: impl FnOnce(&mut TranscriptPane, &mut Window, &mut Context<TranscriptPane>),
    ) {
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let (view, cx) = app.add_window_view(|window, cx| {
            let client = desktop_core::Client::new("https://example.invalid", None).unwrap();
            let mut pane = TranscriptPane::new_pending(client, String::new(), window, cx);
            pane.media.preview_only = true;
            pane
        });
        cx.update(|window, cx| view.update(cx, |pane, cx| check(pane, window, cx)));
    }

    fn documents() -> [(File, &'static str); 3] {
        [
            ("report.html", "text/html", "<p>Report</p>"),
            ("report.HTM", "text/html", ""),
            ("notes.md", "text/markdown", "# Notes"),
        ]
        .map(|(name, mime, text)| {
            let file = File::attachment(&Attachment {
                file_id: "attachment".into(),
                name: name.into(),
                mime_type: mime.into(),
                kind: "file".into(),
                size_bytes: text.len() as u64,
            });
            (file, text)
        })
    }

    fn viewer(file: &File, phase: Phase, cx: &mut App) -> Viewer {
        Viewer {
            show_source: file.line.is_some(),
            group: Group::new(file.clone(), "", &[], ""),
            phase,
            pages: Pages::default(),
            previous: None,
            focus: cx.focus_handle(),
            show_download: false,
            row: String::new(),
            markup: None,
        }
    }

    fn missing_source_phases() -> [(&'static str, Phase); 3] {
        let loading = Phase::Loading {
            _task: Task::ready(()),
        };
        [
            ("loading", loading),
            ("failed", Phase::Failed("Binary document".into())),
            ("unavailable", Phase::AttachmentUnavailable),
        ]
    }

    #[test]
    fn documents_without_source_hide_the_menu_action_and_ignore_dispatch() {
        with_pane(|pane, window, cx| {
            for (mut file, _) in documents() {
                for line in [None, Some(2)] {
                    file.line = line;
                    for (state, phase) in missing_source_phases() {
                        let current = viewer(&file, phase, cx);
                        let initial = current.show_source;
                        let title = current.source_toggle(cx).map(|(title, _)| title);
                        pane.media.viewer = Some(current);
                        pane.toggle_source(window, cx);
                        let source = pane.media.viewer.take().unwrap().show_source;
                        assert_eq!(
                            (title, source),
                            (None, initial),
                            "{} {state} {line:?}",
                            file.name
                        );
                    }
                }
            }
        });
    }

    #[test]
    fn loaded_documents_switch_between_show_source_and_show_preview() {
        with_pane(|pane, window, cx| {
            for (file, text) in documents() {
                let name = &file.name;
                let document = Document::new(text.into(), &file, window, cx);
                let current = viewer(&file, Phase::Text(document), cx);
                assert!(
                    matches!(current.source_toggle(cx), Some(("Show Source", I::Code))),
                    "{name}"
                );
                pane.media.viewer = Some(current);

                pane.toggle_source(window, cx);
                let current = pane.media.viewer.as_ref().unwrap();
                assert!(current.show_source, "{name}");
                assert!(
                    matches!(current.source_toggle(cx), Some(("Show Preview", I::Eye))),
                    "{name}"
                );

                pane.toggle_source(window, cx);
                assert!(!pane.media.viewer.take().unwrap().show_source, "{name}");
            }
        });
    }

    #[test]
    fn svg_media_can_offer_source_before_loading_a_text_document() {
        use desktop_media::preview;

        with_pane(|pane, _, cx| {
            let file = File::named(
                pictures::Source::File("drawing".into()),
                "drawing.svg".into(),
            );
            let request = file.request(Kind::Svg).unwrap();
            let svg = b"<svg xmlns='http://www.w3.org/2000/svg' width='1' height='1'/>";
            let image = preview::vector(svg, 1).unwrap();
            let media =
                cx.new(|cx| preview::Viewer::from_image(pane.client.clone(), request, image, cx));
            let current = viewer(&file, Phase::Media(media), cx);
            assert!(matches!(
                current.source_toggle(cx),
                Some(("Show Source", I::Code))
            ));
        });
    }

    #[test]
    fn workspace_source_action_follows_the_page_only_while_viewing() {
        use desktop_media::document::{PageState, WorkspacePage};

        TestAppContext::single().update(|cx| {
            let source = pictures::Source::Path {
                session: "session".into(),
                path: "index.html".into(),
            };
            let file = File::named(source, "index.html".into());
            for (editing, preview, expected) in [
                (false, None, None),
                (false, Some(true), Some("Show Source")),
                (true, Some(false), None),
                (false, Some(false), Some("Show Preview")),
            ] {
                let page = cx.new(|cx| WorkspacePage {
                    view: cx.new(|_| gpui::Empty).into(),
                    state: PageState {
                        can_edit: true,
                        editing,
                        preview,
                    },
                });
                let current = viewer(&file, Phase::Workspace(page), cx);
                let title = current.source_toggle(cx).map(|(title, _)| title);
                assert_eq!(title, expected, "editing={editing} preview={preview:?}");
            }
        });
    }
}
