use super::{Chip, Source};
use desktop_core::Client;
use desktop_media::preview::{Kind, typed_name};
use desktop_transcript::ComposerFile;
use desktop_ui::run;
use gpui::{Context, RenderImage, Task};
use std::{rc::Rc, sync::Arc};

pub(super) enum Poster {
    Empty,
    Loading { request: Rc<()>, _task: Task<()> },
    Ready(Visual, Arc<RenderImage>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Visual {
    Image,
    Pdf,
    Video,
    Model,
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
            if Kind::media(&typed_name(&file.name, &file.mime_type)) == Some(Kind::Model) {
                return Some(Visual::Model);
            }
        } else if matches!(self.source, Some(Source::Image(..))) {
            return Some(Visual::Image);
        }
        Visual::from_name(&self.name)
    }

    pub(super) fn load_thumbnail(&mut self, client: Client, cx: &mut Context<Self>) {
        if client.is_runner() || !matches!(self.thumbnail, Poster::Empty) {
            return;
        }
        let Some(visual) = self.visual() else {
            return;
        };
        let Some(file) = self.viewer_file() else {
            return;
        };
        let local = !matches!(file, ComposerFile::Uploaded(_));
        let Some(work) = file.thumbnail(client.clone()) else {
            return;
        };
        let request = Rc::new(());
        let current = request.clone();
        let task = run(cx, work, move |this, result, cx| {
            if !matches!(&this.thumbnail, Poster::Loading { request, .. } if Rc::ptr_eq(request, &current))
            {
                return;
            }
            if let Ok(image) = result
                && this.visual() == Some(visual)
            {
                this.thumbnail = Poster::Ready(visual, image);
                cx.on_release(|chip, cx| {
                    if let Poster::Ready(_, image) = &chip.thumbnail {
                        cx.drop_image(image.clone(), None);
                    }
                })
                .detach();
                return;
            }
            this.thumbnail = Poster::Empty;
            if local && this.attachment().is_some() {
                this.load_thumbnail(client, cx);
            }
        });
        self.thumbnail = Poster::Loading {
            request,
            _task: task,
        };
    }
}

impl Visual {
    pub(super) fn from_name(name: &str) -> Option<Self> {
        if Kind::media(name) == Some(Kind::Model) {
            return Some(Self::Model);
        }
        let mime = mime_guess::from_path(name).first_or_octet_stream();
        Self::from_mime(mime.essence_str())
    }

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
