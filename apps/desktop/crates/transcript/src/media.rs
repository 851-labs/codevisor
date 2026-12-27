mod actions;
mod chat;
mod composer;
mod destination;
mod links;
mod original;
mod selection;
mod staged;
pub use staged::StagedAttachments;
mod tile;
pub use tile::message_attachment;
mod transfer;

pub(crate) use crate::attachment::File;
use crate::{
    OpenDocument, TranscriptEvent, TranscriptPane,
    api::Attachment,
    attachment_group::Group,
    previews::{TextPreviews, Thumbnails},
    subagent::Availability,
    viewer::Viewer,
};
pub use composer::ComposerFile;
use destination::Destination;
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
    pub preview_only: bool,
    preview_generation: u64,
    pub error: Option<String>,
    pub downloads: transfer::Downloads,
    menu: Option<actions::FileMenu>,
    add_image: Option<Rc<AddImage>>,
    pub add_markup: Option<Rc<AddMarkup>>,
    copying: Option<Task<()>>,
}

impl Media {
    pub(crate) fn idle(&self) -> bool {
        self.viewer.is_none()
            && self.copying.is_none()
            && !self.menu_open()
            && !self.downloads.running()
    }

    pub(crate) fn menu_open(&self) -> bool {
        self.menu.is_some()
    }

    pub(crate) fn change_preview(&mut self) {
        self.preview_generation = self.preview_generation.wrapping_add(1);
        self.menu = None;
    }

    pub fn new(client: desktop_core::Client, cx: &mut Context<TranscriptPane>) -> Self {
        Self {
            thumbnails: Thumbnails::new(client.clone(), cx),
            excerpts: TextPreviews::new(client, cx),
            viewer: None,
            preview_only: false,
            preview_generation: 0,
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

fn document_tabs(hosted: bool, subagent: Option<Availability>) -> bool {
    match subagent {
        Some(state) => state == Availability::Available,
        None => hosted,
    }
}

impl TranscriptPane {
    fn can_open_document(&self) -> bool {
        document_tabs(
            self.host.is_some() || self.bot_thread.is_reader(),
            self.subagent,
        )
    }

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

    pub(crate) fn document_link(
        &mut self,
        link: &desktop_media::document::PageLink,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        use desktop_media::document::PageLink;
        let Some(viewer) = &self.media.viewer else {
            return;
        };
        let row = viewer.row.clone();
        match link {
            PageLink::Open(target) => self.open_link(&row, target, window, cx),
            PageLink::Menu(target) => match self.link_destination(&row, target) {
                Some(Destination::File(file)) => self.show_file_menu(&row, file, window, cx),
                Some(Destination::External(url)) => {
                    let owner = (!self.client.is_runner()
                        && !self.media.preview_only
                        && self.host.is_some())
                    .then(|| cx.weak_entity());
                    if let Some(menu) = crate::markdown::web_menu(&url, owner.as_ref(), window, cx)
                    {
                        self.present_file_menu(menu, window, cx);
                    }
                }
                _ => {}
            },
        }
    }

    pub(crate) fn open_link(
        &mut self,
        row: &str,
        target: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match self.link_destination(row, target) {
            Some(Destination::External(url)) => cx.open_url(&url),
            Some(Destination::File(file)) => self.open_attachment(row, file, window, cx),
            Some(Destination::Folder(path)) if self.can_open_document() => {
                self.dismiss_viewer(window, cx);
                cx.emit(TranscriptEvent::OpenFile(path));
            }
            _ => {}
        }
    }

    fn open_attachment(
        &mut self,
        row: &str,
        file: File,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.open_file_action(row, &file, window, cx) {
            self.preview_attachment(row, file, window, cx);
        }
    }

    fn preview_attachment(
        &mut self,
        row: &str,
        file: File,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if row.is_empty() {
            if let Some(group) = Group::composer(std::iter::once(Some(file)), 0) {
                self.show_group(row, group, window, cx);
            }
        } else {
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
            && self.can_open_document()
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

#[cfg(test)]
mod tests {
    use super::document_tabs;
    use crate::subagent::Availability::{Available, Loading, Unavailable};
    #[test]
    fn only_ready_subagent_projections_can_open_tabs_on_their_parent() {
        assert!(document_tabs(false, Some(Available)));
        for state in [Loading, Unavailable] {
            assert!(!document_tabs(false, Some(state)));
            assert!(!document_tabs(true, Some(state)));
        }
        assert!(document_tabs(true, None));
        assert!(!document_tabs(false, None));
    }
}
