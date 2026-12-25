use super::File;
use crate::{TranscriptPane, attachment_group::Group};
use desktop_core::Client;
use desktop_media::preview::DeviceFile;
use gpui::{App, Context, DismissEvent, EventEmitter, Window};

pub struct StagedAttachments(Group);

impl StagedAttachments {
    pub fn new(files: impl Iterator<Item = Option<DeviceFile>>, selected: usize) -> Option<Self> {
        let files = files.map(|file| {
            let file = file?;
            let name = file.staged_name()?.to_owned();
            Some(File::device(file, &name, ""))
        });
        Group::composer(files, selected).map(Self)
    }

    pub fn into_view(
        self,
        client: Client,
        window: &mut Window,
        cx: &mut Context<TranscriptPane>,
    ) -> TranscriptPane {
        let mut pane = TranscriptPane::new_pending(client, String::new(), window, cx);
        pane.media.preview_only = true;
        pane.show_group("", self.0, window, cx);
        pane
    }
}

impl EventEmitter<DismissEvent> for TranscriptPane {}

impl TranscriptPane {
    pub fn attachment_preview_open(&self) -> bool {
        self.media.viewer.is_some()
    }

    pub fn focus_attachment(&self, window: &mut Window, cx: &mut App) {
        if let Some(viewer) = &self.media.viewer
            && !viewer.focus.contains_focused(window, cx)
        {
            window.focus(&viewer.focus, cx);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{attachment::Preview, pictures::Source};
    use desktop_media::preview::Kind;

    fn staged(name: &str) -> Option<DeviceFile> {
        DeviceFile::staged(name.into(), || {
            unreachable!("building a group must not read files")
        })
    }

    #[test]
    fn paging_preserves_the_selected_index_and_never_adds_a_non_staged_neighbor() {
        let files = [
            staged("Report.md"),
            None,
            DeviceFile::selected(std::env::temp_dir().join("unrelated.pdf")),
            staged("Image.svg"),
            staged("Video.mp4"),
        ];
        for i in [1, 2, 5] {
            assert!(StagedAttachments::new(files.iter().cloned(), i).is_none());
        }
        let mut group = StagedAttachments::new(files.into_iter(), 3).unwrap().0;
        assert_eq!(group.current().preview, Preview::Media(Kind::Svg));
        assert!(matches!(group.current().source, Source::Device(_)));
        assert_eq!(group.position().as_deref(), Some("2 of 3"));
        assert!(group.step(1));
        assert_eq!(group.current().preview, Preview::Media(Kind::Video));
        assert!(group.step(1));
        assert_eq!(group.current().preview, Preview::Text);
        assert_eq!(group.current().name, "Report.md");
        assert!(group.step(-1));
        assert_eq!(group.current().name, "Video.mp4");
    }
}
