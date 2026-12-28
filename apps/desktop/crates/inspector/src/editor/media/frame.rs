use super::{Preview, Rendered, SharedBuffer, Snapshot, Source};
use crate::{FilePane, preview::Kind};
use anyhow::{Context as _, Result, ensure};
use desktop_core::Client;
use gpui::{App, Focusable, Pixels, Size, Window, px};
use gpui_component::input::Rope;

impl FilePane {
    pub fn line_frame_visible(
        &self,
        client: &desktop_core::Client,
        path: &str,
        field: &gpui::FocusHandle,
        window: &Window,
        cx: &App,
    ) -> Result<bool> {
        let source = self.frame_source(path, cx)?.read(cx);
        let input = source.line.read(cx);
        ensure!(
            client.is_worktree_preview()
                && client.verified_server_id().is_some()
                && source.matches_frame(client, path, cx)
                && !source.covered
                && source.lightbox.is_none()
                && source.line_dialog.is_some()
                && input.focus_handle(cx) == *field
                && field.is_focused(window)
                && input.value().is_empty(),
            "The Go to Line dialog changed."
        );
        let bounds = input.input_bounds();
        let background_ready =
            source.viewer.is_some() || source.syntax.ready(window.viewport_size());
        Ok(background_ready
            && field.is_rendered(window)
            && has_area(bounds.size)
            && window.fully_visible_bounds().contains(&bounds.center()))
    }

    pub fn prepare_source_frame(&self, path: &str, window: &Window, cx: &App) -> Result<bool> {
        let source = self.frame_source(path, cx)?.read(cx);
        ensure!(
            !source.preview && source.viewer.is_none(),
            "Expected the file editor in source mode."
        );
        if !Frame::Source.ready(source, path, window, cx)? {
            return Ok(false);
        }

        let editor = source.editor.read(cx);
        Ok(source.pending_viewport.is_none()
            && source.syntax.ready(window.viewport_size())
            && editor.focus_handle(cx).is_rendered(window)
            && editor
                .text_bounds()
                .is_some_and(|bounds| has_area(bounds.size))
            && editor
                .visible_row_range()
                .is_some_and(|rows| !rows.is_empty()))
    }

    pub fn prepare_image_frame(
        &self,
        client: &Client,
        path: &str,
        size: u64,
        drawer_open: bool,
        window: &Window,
        cx: &App,
    ) -> Result<bool> {
        let source = self.frame_source(path, cx)?.read(cx);
        let doc = source.document.read(cx);
        ensure!(
            client.is_worktree_preview()
                && client.verified_server_id().is_some()
                && source.matches_frame(client, path, cx)
                && source.kind == Some(Kind::Image)
                && source.preview
                && source.pane_visibility() == Some(true)
                && source.lightbox.is_none()
                && source.line_dialog.is_none()
                && source.message.is_none()
                && doc.backup_error.is_none()
                && doc.legacy_backup.is_none(),
            "Expected the selected local image viewer."
        );
        if !image_document_ready(
            &doc.content,
            path,
            size,
            doc.loading.is_some(),
            source.applied,
            source.media_version.as_deref(),
        )? {
            return Ok(false);
        }
        let Some(Rendered::Media(viewer)) = &source.viewer else {
            anyhow::bail!("The image viewer is unavailable.");
        };
        Ok(viewer
            .read(cx)
            .file_frame_ready(client, path, size, window, cx)?
            && source.covered == drawer_open
            && source.focus.is_rendered(window))
    }

    pub fn prepare_markdown_frame(
        &self,
        path: &str,
        window: &mut Window,
        cx: &mut App,
    ) -> Result<bool> {
        self.frame_source(path, cx)?.update(cx, |source, cx| {
            if !Frame::Markdown.ready(source, path, window, cx)? {
                return Ok(false);
            }

            let activating = !source.preview;
            if activating {
                source.reveal(None, true, window, cx);
            }
            ensure!(
                source.preview && matches!(source.viewer, Some(Rendered::Markdown(_))),
                "The editor could not show the Markdown preview."
            );
            Ok(!activating && has_area(source.markup_scroll.bounds().size))
        })
    }
}

impl Source {
    pub(crate) fn matches_frame(&self, client: &Client, path: &str, cx: &App) -> bool {
        let doc = self.document.read(cx);
        doc.active()
            && doc.client.connection_id() == client.connection_id()
            && doc.location.path == path
            && self.location.path == path
            && self.reviewing.is_none()
    }
}

enum Frame {
    Source,
    Markdown,
}

fn frame_document<'a>(
    content: &'a SharedBuffer,
    path: &str,
    loading: bool,
) -> Result<Option<&'a Snapshot>> {
    let buffer = &content.buffer;
    ensure!(buffer.issue.is_none(), "Could not load the requested file.");
    if loading {
        return Ok(None);
    }
    let base = buffer.base.as_deref().context("Missing file document.")?;
    ensure!(
        content.seen && base.path == path,
        "The file path changed during rendering."
    );
    Ok(Some(base))
}

fn image_document_ready(
    content: &SharedBuffer,
    path: &str,
    size: u64,
    loading: bool,
    applied: Option<u64>,
    media_version: Option<&str>,
) -> Result<bool> {
    let Some(base) = frame_document(content, path, loading)? else {
        return Ok(false);
    };
    ensure!(
        base.content.is_none()
            && !base.writable
            && !base.version.is_empty()
            && base.size == size
            && !content.buffer.dirty
            && !content.buffer.saving,
        "The image document changed during rendering."
    );
    Ok(applied == Some(content.revision) && media_version == Some(base.version.as_str()))
}

impl Frame {
    fn ready(self, source: &Source, path: &str, window: &Window, cx: &App) -> Result<bool> {
        let doc = source.document.read(cx);
        ensure!(
            doc.backup_error.is_none(),
            "Could not load the file backup."
        );
        let installed = self.text_ready(
            &doc.content,
            path,
            doc.loading.is_some(),
            source.applied,
            source.editor.read(cx).text(),
        )?;
        Ok(installed && source.focus.is_rendered(window))
    }

    fn text_ready(
        &self,
        content: &SharedBuffer,
        path: &str,
        loading: bool,
        applied: Option<u64>,
        editor: &Rope,
    ) -> Result<bool> {
        let Some(base) = frame_document(content, path, loading)? else {
            return Ok(false);
        };
        let buffer = &content.buffer;
        let text = base
            .content
            .as_deref()
            .context("Expected a text document.")?;
        ensure!(
            !buffer.dirty && !buffer.saving && content.text == text,
            "The file has local changes."
        );
        if let Self::Markdown = self {
            ensure!(
                Preview::for_snapshot(path, base, true) == Some(Preview::Markdown),
                "Expected a Markdown text document."
            );
        }
        if applied != Some(content.revision) {
            return Ok(false);
        }
        ensure!(
            editor == &content.text,
            "The editor text changed during rendering."
        );
        Ok(true)
    }
}

fn has_area(size: Size<Pixels>) -> bool {
    size.width > px(0.) && size.height > px(0.)
}

#[cfg(test)]
mod tests {
    use super::{Frame, Rope, SharedBuffer, image_document_ready};
    use crate::{document::Issue, editor::media::file_snapshot};

    #[test]
    fn image_frames_track_media_versions_even_when_the_editor_revision_is_unchanged() {
        let path = "/repo/chart.webp";
        let mut file = SharedBuffer::default();
        let snapshot = |version| {
            let mut base = file_snapshot(path, version, None);
            base.size = 97;
            base.writable = false;
            base
        };
        let ready = |file: &SharedBuffer, loading, applied, version: &str| {
            image_document_ready(file, path, 97, loading, applied, Some(version))
        };
        assert!(!ready(&file, true, None, "1").unwrap());
        assert!(ready(&file, false, None, "1").is_err());
        file.receive(None, Ok(Some(snapshot("1"))), false);
        assert!(!ready(&file, false, None, "1").unwrap());
        let applied = Some(file.revision);
        assert!(ready(&file, false, applied, "1").unwrap());
        assert!(!ready(&file, true, applied, "1").unwrap());
        assert!(image_document_ready(&file, path, 98, false, applied, Some("1")).is_err());

        file.receive(file.buffer.version(), Ok(Some(snapshot("2"))), false);
        assert!(!ready(&file, false, applied, "1").unwrap());
        assert!(ready(&file, false, applied, "2").unwrap());
        file.receive(file.buffer.version(), Err(Issue::Missing), false);
        assert!(ready(&file, false, applied, "2").is_err());
    }

    #[test]
    fn only_a_confirmed_read_only_binary_document_can_back_an_image_frame() {
        let path = "/repo/image.png";
        let ready = |file: &SharedBuffer| {
            image_document_ready(file, path, 3, false, Some(file.revision), Some("1"))
        };
        for (content, writable) in [(Some("abc"), false), (None, true), (None, false)] {
            let mut file = SharedBuffer::default();
            let mut base = file_snapshot(path, "1", content);
            base.size = 3;
            base.writable = writable;
            file.receive(None, Ok(Some(base)), false);
            if content.is_some() || writable {
                assert!(ready(&file).is_err());
                continue;
            }
            assert!(ready(&file).unwrap());
            file.retarget(path, false);
            assert!(ready(&file).is_err());
        }
    }

    #[test]
    fn source_frames_wait_for_loading_but_fail_on_missing_or_unsupported_documents() {
        let path = "/repo/main.rs";
        let mut file = SharedBuffer::default();
        let editor = Rope::new();
        let ready = |file: &SharedBuffer, loading| {
            Frame::Source.text_ready(file, path, loading, None, &editor)
        };
        assert!(!ready(&file, true).unwrap());
        assert!(ready(&file, false).is_err());

        file.receive(None, Err(Issue::Failure("offline".into())), false);
        assert!(ready(&file, true).is_err());
        file.receive(None, Ok(Some(file_snapshot(path, "1", None))), false);
        assert!(ready(&file, false).is_err());
    }

    #[test]
    fn frames_wait_for_the_current_revision_and_reject_failed_reloads() {
        let path = "/repo/note.MDX";
        for frame in [Frame::Source, Frame::Markdown] {
            let ready = |file: &SharedBuffer, applied, editor: &Rope| {
                frame.text_ready(file, path, false, applied, editor)
            };
            let mut file = SharedBuffer::default();
            let mut first = file_snapshot(path, "1", Some(""));
            first.writable = false;
            file.receive(None, Ok(Some(first)), false);
            let empty = Rope::new();
            let applied = Some(file.revision);
            assert!(!ready(&file, None, &empty).unwrap());
            assert!(ready(&file, applied, &empty).unwrap());
            assert!(
                !frame
                    .text_ready(&file, path, true, applied, &empty)
                    .unwrap()
            );
            assert!(
                frame
                    .text_ready(&file, "/repo/other.md", false, applied, &empty)
                    .is_err()
            );

            let next = file_snapshot(path, "2", Some("# Updated"));
            file.receive(file.buffer.version(), Ok(Some(next)), false);
            assert!(!ready(&file, applied, &empty).unwrap());
            let applied = Some(file.revision);
            assert!(ready(&file, applied, &empty).is_err());
            let updated = Rope::from("# Updated");
            assert!(ready(&file, applied, &updated).unwrap());

            file.receive(file.buffer.version(), Err(Issue::Missing), false);
            assert!(ready(&file, applied, &updated).is_err());
        }
    }

    #[test]
    fn matching_editor_text_is_insufficient_for_an_unconfirmed_rename_or_local_edit() {
        let mut file = SharedBuffer::default();
        let first = file_snapshot("/repo/first.rs", "1", Some("original"));
        file.receive(None, Ok(Some(first)), false);
        let path = "/repo/renamed.rs";
        let ready = |file: &SharedBuffer, editor: &Rope| {
            Frame::Source.text_ready(file, path, false, Some(file.revision), editor)
        };
        let original = Rope::from("original");
        file.retarget(path, false);
        assert!(ready(&file, &original).is_err());
        file.receive(
            file.buffer.version(),
            Ok(Some(file_snapshot(path, "1", Some("original")))),
            false,
        );
        assert!(ready(&file, &original).unwrap());

        let draft = Rope::from("local edit");
        file.edit(draft.clone(), &[]);
        assert!(ready(&file, &draft).is_err());
    }

    #[test]
    fn plain_text_and_html_can_render_as_source_only() {
        for path in ["/repo/main.rs", "/repo/index.html"] {
            let mut file = SharedBuffer::default();
            file.receive(
                None,
                Ok(Some(file_snapshot(path, "1", Some("λ\r\n")))),
                false,
            );
            let editor = Rope::from("λ\r\n");
            let ready =
                |frame: Frame| frame.text_ready(&file, path, false, Some(file.revision), &editor);
            assert!(ready(Frame::Source).unwrap());
            assert!(ready(Frame::Markdown).is_err());
        }
    }
}
