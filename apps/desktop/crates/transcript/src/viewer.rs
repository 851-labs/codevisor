mod document;
mod download;
mod markup;
mod panel;
mod workspace;
pub use workspace::OpenWorkspacePage;

use crate::{
    TranscriptPane,
    attachment::{File, Preview},
    attachment_group::Group,
    pictures::{Source, render_inline},
};
use anyhow::Result;
use desktop_media::{keyboard, preview};
use document::{Document, Pages};
use gpui::{App, Context, Entity, FocusHandle, RenderImage, Task, Window, prelude::*};
use std::sync::Arc;

pub(crate) struct Viewer {
    group: Group,
    phase: Phase,
    pages: Pages,
    previous: Option<FocusHandle>,
    pub(super) focus: FocusHandle,
    show_download: bool,
    show_source: bool,
    pub(super) row: String,
    markup: Option<Entity<markup::Markup>>,
}

enum Phase {
    Loading { _task: Task<()> },
    Media(Entity<preview::Viewer>),
    Text(Document),
    Workspace(Entity<desktop_media::document::WorkspacePage>),
    AttachmentUnavailable,
    Failed(String),
}

#[cfg(feature = "ui-frames")]
impl TranscriptPane {
    pub fn staged_image_ready(&self, window: &Window, cx: &App) -> Result<bool> {
        let Some(viewer) = &self.media.viewer else {
            anyhow::bail!("The image preview closed.");
        };
        anyhow::ensure!(
            self.media.preview_only && viewer.on_device() && viewer.group.from_composer,
            "Expected a local staged preview."
        );
        match &viewer.phase {
            Phase::Loading { .. } => Ok(false),
            Phase::Media(view) if view.read(cx).loading() => Ok(false),
            Phase::Media(view) if view.read(cx).image().is_some() => {
                Ok(viewer.focus.is_rendered(window)
                    && view.read(cx).image_ready(window.scale_factor(), cx))
            }
            _ => anyhow::bail!("Image preview failed."),
        }
    }
}

impl Viewer {
    pub(crate) fn has_message(&self) -> bool {
        !self.group.from_composer
    }

    pub(crate) fn on_device(&self) -> bool {
        matches!(self.group.current().source, Source::Device(_))
    }

    pub(crate) fn document_path(&self) -> Option<&str> {
        match &self.group.current().source {
            Source::Path { path, .. } => Some(path),
            _ => None,
        }
    }
}

impl TranscriptPane {
    pub(crate) fn preview_image(&self, source: &Source, cx: &App) -> Option<Arc<RenderImage>> {
        let viewer = self.media.viewer.as_ref()?;
        if let Phase::Media(media) = &viewer.phase
            && &viewer.group.current().source == source
        {
            return media.read(cx).image();
        }
        None
    }

    pub(crate) fn previewing(&self, source: &Source) -> bool {
        self.media
            .viewer
            .as_ref()
            .is_some_and(|viewer| &viewer.group.current().source == source)
    }

    pub(crate) fn show_viewer(
        &mut self,
        row: &str,
        file: File,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let group = Group::new(file, row, &self.rows, &self.session_id);
        self.show_group(row, group, window, cx);
    }

    pub(crate) fn show_group(
        &mut self,
        row: &str,
        group: Group,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        keyboard::install(cx);
        self.media.change_preview();
        let previous = match self.media.viewer.take() {
            Some(viewer) => viewer.previous,
            None => window.focused(cx),
        };
        self.reset_selection(cx);
        self.media.error = None;
        let show_source = group.current().line.is_some();
        let focus = cx.focus_handle();
        Self::focus_preview(&focus, window, cx);
        let phase = self.load_preview(&group, show_source, window, cx);
        self.media.viewer = Some(Viewer {
            group,
            phase,
            previous,
            focus,
            pages: Pages::default(),
            show_download: false,
            show_source,
            row: row.to_owned(),
            markup: None,
        });
        cx.notify();
    }

    pub(crate) fn step_viewer(
        &mut self,
        delta: isize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(mut viewer) = self.media.viewer.take() else {
            return;
        };
        let index = viewer.group.index();
        if viewer.markup.is_none() && (delta == 0 || viewer.group.step(delta)) {
            self.media.change_preview();
            Self::focus_preview(&viewer.focus, window, cx);
            viewer.show_download = false;
            if delta != 0 {
                viewer.pages.save(index, viewer.show_source, &viewer.phase);
                viewer.show_source = viewer.group.current().line.is_some();
            }
            viewer.phase = if let Some((source, phase)) = viewer.pages.take(viewer.group.index()) {
                viewer.show_source = source;
                phase
            } else {
                self.load_preview(&viewer.group, viewer.show_source, window, cx)
            };
            cx.notify();
        }
        self.media.viewer = Some(viewer);
    }

    fn focus_preview(focus: &FocusHandle, window: &mut Window, cx: &mut Context<Self>) {
        gpui_base::TextSelection::clear(window, cx);
        window.focus(focus, cx);
    }

    fn load_preview(
        &self,
        group: &Group,
        show_source: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Phase {
        let file = group.current();
        if self.client.is_runner() && matches!(file.source, Source::File(_)) {
            return Phase::AttachmentUnavailable;
        }
        match file.preview {
            Preview::Media(kind) if kind != preview::Kind::Svg || !show_source => self
                .load_media(group, kind, window, cx)
                .unwrap_or_else(|error| Phase::Failed(error.to_string())),
            Preview::None => Phase::Failed("Preview unavailable".into()),
            _ => self
                .load_workspace_page(file, window, cx)
                .unwrap_or_else(|| Document::load(self.client.clone(), file.clone(), window, cx)),
        }
    }

    fn load_media(
        &self,
        group: &Group,
        kind: preview::Kind,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<Phase> {
        let file = group.current();
        let client = self.client.clone();
        let request = file.request(kind)?;
        let poster = self.media.thumbnails.read(cx).cached(&file.thumbnail_key());
        let media = match (&file.source, poster) {
            (Source::Device(local), _) => cx.new(|cx| {
                preview::Viewer::from_device(local.clone(), request, window, cx).in_lightbox()
            }),
            (Source::Inline(_), Some(image)) => {
                cx.new(|cx| preview::Viewer::from_image(client, request, image, cx).in_lightbox())
            }
            (Source::Inline(uri), None) => {
                let task = desktop_ui::run_in(
                    window,
                    cx,
                    render_inline(uri.clone()),
                    move |pane, result, window, cx| {
                        let Some(viewer) = pane.media.viewer.as_mut() else {
                            return;
                        };
                        viewer.phase = match result {
                            Ok(image) => {
                                let media = cx.new(|cx| {
                                    preview::Viewer::from_image(client, request, image, cx)
                                        .in_lightbox()
                                });
                                if viewer.focus.is_focused(window) {
                                    media.update(cx, |viewer, cx| viewer.focus(window, cx));
                                }
                                Phase::Media(media)
                            }
                            Err(error) => Phase::Failed(error.to_string()),
                        };
                    },
                );
                return Ok(Phase::Loading { _task: task });
            }
            (Source::File(_) | Source::Path { .. }, poster) => cx.new(|cx| {
                preview::Viewer::from_original(client, request, window, cx)
                    .with_poster(poster)
                    .in_lightbox()
            }),
        };
        media.update(cx, |viewer, cx| viewer.focus(window, cx));
        Ok(Phase::Media(media))
    }

    pub(crate) fn dismiss_viewer(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(viewer) = self.media.viewer.take() {
            self.media.change_preview();
            gpui_base::TextSelection::clear(window, cx);
            let previous = viewer
                .previous
                .as_ref()
                .filter(|focus| focus.is_rendered(window));
            window.focus(previous.unwrap_or(&self.focus), cx);
            if self.media.preview_only {
                cx.emit(gpui::DismissEvent);
            }
            cx.notify();
        }
    }

    pub(crate) fn copy_preview(&mut self, cx: &mut Context<Self>) {
        if let Some(viewer) = &self.media.viewer {
            self.copy_file(&viewer.group.current().clone(), cx);
        }
    }

    pub(crate) fn save_preview(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(viewer) = &self.media.viewer {
            self.save_file(&viewer.group.current().clone(), window, cx);
        }
    }
}
