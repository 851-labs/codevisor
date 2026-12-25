use super::{compose::is_photo, picker::picker_result};
use crate::upload::MAX_FILES;
use anyhow::Result;
use gpui::{App, Image, PathPromptOptions, Window};
use std::{path::PathBuf, pin::Pin, sync::Arc};

pub enum PickedFile {
    File(PathBuf),
    Photo(String, Arc<Image>),
}

pub struct PickedAttachments {
    pub items: Vec<PickedFile>,
    pub warning: Option<&'static str>,
}

type Choice = Pin<Box<dyn Future<Output = Result<Option<PickedAttachments>>>>>;

pub fn pick_attachments(photos: bool, slots: usize, _window: &Window, cx: &mut App) -> Choice {
    if slots == 0 {
        return Box::pin(async { anyhow::bail!("Attach up to {MAX_FILES} files per message.") });
    }
    #[cfg(target_os = "macos")]
    if photos && desktop_media::photos::available() {
        let picker = desktop_media::photos::choose(
            _window,
            cx,
            slots.min(MAX_FILES),
            crate::upload::MAX_BYTES as usize,
        );
        return Box::pin(async move {
            Ok(picker.await?.map(|selection| PickedAttachments {
                items: selection
                    .images
                    .into_iter()
                    .map(|(name, image)| PickedFile::Photo(name, image))
                    .collect(),
                warning: (selection.skipped > 0).then_some(
                    "Some photos couldn’t be loaded. Try choosing them separately or use Files.",
                ),
            }))
        });
    }
    let picker = desktop_ui::prompt_for_paths(
        cx,
        PathPromptOptions {
            files: true,
            directories: false,
            multiple: true,
            prompt: Some(
                if photos {
                    "Attach Photos"
                } else {
                    "Attach Files"
                }
                .into(),
            ),
        },
    );
    Box::pin(async move { Ok(picker_result(picker.await)?.map(|paths| files(paths, photos))) })
}

fn files(paths: Vec<PathBuf>, photos: bool) -> PickedAttachments {
    let count = paths.len();
    let items: Vec<_> = paths
        .into_iter()
        .filter(|path| !photos || is_photo(path))
        .map(PickedFile::File)
        .collect();
    PickedAttachments {
        warning: (items.len() != count)
            .then_some("Choose an image or use Files to attach other items."),
        items,
    }
}

#[cfg(test)]
mod tests {
    use super::{PickedFile, files};

    #[test]
    fn photo_file_dialog_retains_images_in_selection_order_and_reports_other_items() {
        let paths = vec!["one.HEIC".into(), "note.pdf".into(), "three.png".into()];
        let picked = files(paths.clone(), true);
        assert!(picked.warning.is_some());
        assert!(
            matches!(&picked.items[..], [PickedFile::File(a),PickedFile::File(b)] if a == &paths[0] && b == &paths[2])
        );
        let picked = files(paths, false);
        assert!(picked.warning.is_none());
        assert_eq!(picked.items.len(), 3);
    }
}
