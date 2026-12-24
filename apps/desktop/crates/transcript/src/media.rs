mod actions;
mod composer;
mod links;
mod tile;
mod transfer;

pub(crate) use crate::attachment::File;
use crate::{
    OpenDocument, TranscriptEvent, TranscriptPane,
    api::Attachment,
    pictures::Source,
    previews::{TextPreviews, Thumbnails},
    viewer::Viewer,
};
pub use composer::ComposerFile;
use gpui::{App, ClipboardItem, Context, Entity, Task, Window};
pub(crate) use links::{
    ATTACHMENTS, Link, attachment_id, attachment_name, fragment_line, in_document, leaf, link,
    valid_id,
};
use std::rc::Rc;
pub(crate) use tile::{Placement, pending};
pub(crate) use transfer::Download;

pub(crate) type AddMarkup =
    dyn Fn(String, std::sync::Arc<gpui::Image>, &mut Window, &mut App) -> anyhow::Result<()>;
type AddImage = dyn Fn(Attachment, &mut Window, &mut App);

pub(crate) struct Media {
    pub thumbnails: Entity<Thumbnails>,
    pub excerpts: Entity<TextPreviews>,
    pub viewer: Option<Viewer>,
    pub error: Option<String>,
    pub downloads: transfer::Downloads,
    menu: Option<actions::FileMenu>,
    add_image: Option<Rc<AddImage>>,
    pub add_markup: Option<Rc<AddMarkup>>,
    copying: Option<Task<()>>,
}

impl Media {
    pub(crate) fn menu_open(&self) -> bool {
        self.menu.is_some()
    }

    pub fn new(client: desktop_core::Client, cx: &mut Context<TranscriptPane>) -> Self {
        Self {
            thumbnails: Thumbnails::new(client.clone(), cx),
            excerpts: TextPreviews::new(client, cx),
            viewer: None,
            error: None,
            downloads: transfer::Downloads::default(),
            menu: None,
            add_image: None,
            add_markup: None,
            copying: None,
        }
    }
}

pub(crate) fn copy_text(text: String, cx: &mut App) {
    desktop_media::clipboard::invalidate(cx);
    cx.write_to_clipboard(ClipboardItem::new_string(text));
}

impl TranscriptPane {
    pub fn with_add_markup(
        mut self,
        add: impl Fn(String, std::sync::Arc<gpui::Image>, &mut Window, &mut App) -> anyhow::Result<()>
        + 'static,
    ) -> Self {
        if self.subagent.is_none() {
            self.media.add_markup = Some(Rc::new(add));
        }
        self
    }

    pub fn with_add_image(
        mut self,
        add: impl Fn(Attachment, &mut Window, &mut App) + 'static,
    ) -> Self {
        if self.subagent.is_none() {
            self.media.add_image = Some(Rc::new(add));
        }
        self
    }

    pub(crate) fn open_link(
        &mut self,
        row: &str,
        target: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let file = match link(target) {
            Some(Link::External(url)) => return cx.open_url(&url),
            _ if self.media.viewer.as_ref().is_some_and(Viewer::on_device) => return,
            Some(Link::File { path, line }) => {
                let path = match self.media.viewer.as_ref().and_then(Viewer::document_path) {
                    Some(document) => {
                        let Some(path) = in_document(document, &path) else {
                            return;
                        };
                        path
                    }
                    None => path,
                };
                let Some(name) = leaf(&path).map(str::to_owned) else {
                    if self.subagent.is_none() {
                        self.dismiss_viewer(window, cx);
                        cx.emit(TranscriptEvent::OpenFile(path));
                    }
                    return;
                };
                let source = Source::Path {
                    path,
                    session: self.session_id.clone(),
                };
                let mut file = File::named(source, name);
                file.line = line;
                file
            }
            other => {
                let projection = self
                    .rows
                    .iter()
                    .find(|line| line.id() == row)
                    .and_then(|line| line.message())
                    .map(|r| r.turn.projection());
                if let Some(Link::Attachment(id)) = other {
                    let source = Source::File(id);
                    let mut file = projection
                        .and_then(|p| p.files.iter().find(|file| file.source == source))
                        .cloned()
                        .unwrap_or_else(|| {
                            File::named(
                                source,
                                attachment_name(target).unwrap_or_else(|| "Attachment".into()),
                            )
                        });
                    file.line = fragment_line(target);
                    file
                } else if let Some(file) = projection.and_then(|p| p.embedded(target)) {
                    file.clone()
                } else {
                    return;
                }
            }
        };
        self.open_attachment(row, file, window, cx);
    }

    fn open_attachment(
        &mut self,
        row: &str,
        file: File,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.open_file_action(row, &file, window, cx) {
            self.show_viewer(row, file, window, cx);
        }
    }

    fn open_file_action(
        &mut self,
        row: &str,
        file: &File,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if window.modifiers().secondary(cx)
            && (self.host.is_some() || self.bot_thread.is_reader())
            && let Some(target) = file.target()
        {
            self.open_in_tab(target, file.line, window, cx);
            return true;
        }
        if !file.previewable() {
            self.show_file_menu(row, file.clone(), window, cx);
            return true;
        }
        false
    }

    fn open_in_tab(
        &mut self,
        path: String,
        line: Option<u32>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.dismiss_viewer(window, cx);
        cx.emit(OpenDocument { path, line });
    }
}
