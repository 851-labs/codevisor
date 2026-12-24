use super::{Chip, Source};
use desktop_core::Client;
use desktop_transcript::ComposerFile;
use desktop_ui::run;
use gpui::{Context, RenderImage, Task};
use std::sync::Arc;

pub(super) enum Poster {
    Empty,
    Loading { _task: Task<()> },
    Ready(Arc<RenderImage>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Visual {
    Image,
    Pdf,
    Video,
}

impl Chip {
    pub(super) fn visual(&self) -> Option<Visual> {
        if let Some(file) = self.attachment() {
            if file.kind == "image" {
                return Some(Visual::Image);
            }
            if let Some(kind) = Visual::from_mime(&file.mime_type) {
                return Some(kind);
            }
        } else if matches!(self.source, Some(Source::Image(..))) {
            return Some(Visual::Image);
        }
        let mime = mime_guess::from_path(&self.name).first_or_octet_stream();
        Visual::from_mime(mime.essence_str())
    }

    pub(super) fn load_thumbnail(&mut self, client: Client, cx: &mut Context<Self>) {
        if !matches!(self.thumbnail, Poster::Empty) || self.visual() != Some(Visual::Image) {
            return;
        }
        let Some(file) = self.viewer_file() else {
            return;
        };
        let local = !matches!(file, ComposerFile::Uploaded(_));
        let Some(work) = file.thumbnail(client.clone()) else {
            return;
        };
        let task = run(cx, work, move |this, result, cx| match result {
            Ok(image) => {
                this.thumbnail = Poster::Ready(image);
                cx.on_release(|chip, cx| {
                    if let Poster::Ready(image) = &chip.thumbnail {
                        cx.drop_image(image.clone(), None);
                    }
                })
                .detach();
            }
            Err(_) => {
                this.thumbnail = Poster::Empty;
                if local && this.attachment().is_some() {
                    this.load_thumbnail(client, cx);
                }
            }
        });
        self.thumbnail = Poster::Loading { _task: task };
    }
}

impl Visual {
    fn from_mime(mime: &str) -> Option<Self> {
        let mime = mime.split(';').next()?.trim();
        let (category, _) = mime.split_once('/')?;
        if category.eq_ignore_ascii_case("image") {
            Some(Self::Image)
        } else if category.eq_ignore_ascii_case("video") {
            Some(Self::Video)
        } else if mime.eq_ignore_ascii_case("application/pdf") {
            Some(Self::Pdf)
        } else {
            None
        }
    }
}
