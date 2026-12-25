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
            format(self.group.current())?;
            self.show_source
        };
        Some(if show_source {
            ("Show Preview", I::Eye)
        } else {
            ("Show Source", I::Code)
        })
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
        let Some(kind) = format(viewer.group.current()) else {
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
