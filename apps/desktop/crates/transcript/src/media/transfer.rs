use super::File;
use crate::{
    TranscriptPane,
    pictures::{Source, clipboard_image, inline_image},
};
use anyhow::{Context as _, Result};
use desktop_media::{clipboard, transfer};
use desktop_ui::{icon, row};
use gpui::{Context, Task, Window, div, prelude::*, px};
use gpui_component::{WindowExt, notification::Notification};
use gpui_kit_assets::IconName;
use std::{
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};

impl TranscriptPane {
    pub(crate) fn transfer_error(&self, cx: &Context<Self>) -> Option<impl IntoElement + use<>> {
        let error = self.media.error.as_ref()?;
        Some(
            row()
                .id("transfer-error")
                .w_full()
                .justify_center()
                .gap(px(6.))
                .py(px(5.))
                .px(px(14.))
                .text_size(px(12.))
                .cursor_pointer()
                .child(icon(IconName::CircleAlert, 14.))
                .child(div().min_w_0().truncate().child(error.clone()))
                .child(icon(IconName::X, 12.))
                .on_click(cx.listener(|pane, _, _, cx| {
                    pane.media.error = None;
                    cx.notify();
                })),
        )
    }

    pub(crate) fn copy_file(&mut self, file: &File, cx: &mut Context<Self>) {
        self.media.error = None;
        self.media.copying = None;
        let client = self.client.clone();
        if file.is_image() {
            clipboard::invalidate(cx);
            let generation = clipboard::generation(cx);
            let loaded = self.preview_image(&file.source, cx);
            self.media.copying = Some(desktop_ui::run(
                cx,
                clipboard_image(file.clone(), client, loaded),
                move |pane, result, cx| {
                    pane.media.copying = None;
                    if clipboard::generation(cx) != generation {
                        return;
                    }
                    if let Err(error) = result.and_then(|data| {
                        clipboard::handle(cx)?.set_image(data)?;
                        Ok(())
                    }) {
                        pane.media.error = Some(format!("Unable to copy image. {error}"));
                    }
                },
            ));
        } else {
            match file.source.clipboard_item(file.download_name()) {
                Ok(item) => {
                    clipboard::copy(client, vec![item], cx, |pane, error| {
                        pane.media.error = error
                    });
                }
                Err(error) => self.media.error = Some(error.to_string()),
            }
        }
        cx.notify();
    }

    pub(crate) fn download_file(
        &mut self,
        file: &File,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let source = file.source.clone();
        if self.media.downloads.busy(&source) {
            return;
        }
        if self.media.viewer.is_none() && !source.local_data() {
            match source.url() {
                Ok(url) => transfer::download_original(
                    self.client.clone(),
                    url,
                    file.download_name(),
                    window,
                    cx,
                ),
                Err(error) => window.push_notification(Notification::error(error.to_string()), cx),
            }
            return;
        }
        self.media.downloads.start(source.clone());
        let name = file.download_name().to_owned();
        let client = self.client.clone();
        let work = download(client, source.clone(), name.clone());
        desktop_ui::run_in(window, cx, work, move |pane, result, window, cx| {
            let status = match result {
                Ok(path) => Download::Saved(path),
                Err(error) => Download::Failed(error.to_string()),
            };
            if !pane.previewing(&source) {
                let notice = match &status {
                    Download::Saved(path) => {
                        let path = path.clone();
                        Notification::success(format!("Downloaded {name}"))
                            .on_click(move |_, _, cx| cx.reveal_path(&path))
                    }
                    Download::Failed(error) => {
                        Notification::error(error.clone()).title("Unable to Download")
                    }
                    Download::Running => return,
                };
                window.push_notification(notice, cx);
            }
            pane.media.downloads.finish(source, status, cx);
        })
        .detach();
        cx.notify();
    }

    #[cfg(target_os = "macos")]
    pub(super) fn share_file(
        &mut self,
        selection: std::rc::Rc<super::selection::Selection>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let source = selection.file.source.clone();
        let name = selection.file.download_name().to_owned();
        let current =
            move |pane: &Self, window: &Window, _: &gpui::App| selection.current(pane, window);
        if source.local_data() {
            return desktop_media::sharing::start(
                &name,
                move |dir| source.stage_local(dir),
                current,
                window,
                cx,
            );
        }
        match source.url() {
            Ok(url) => {
                desktop_media::sharing::remote(self.client.clone(), url, &name, current, window, cx)
            }
            Err(error) => window.push_notification(Notification::error(error.to_string()), cx),
        }
    }

    pub(crate) fn save_file(&mut self, file: &File, window: &mut Window, cx: &mut Context<Self>) {
        if file.source.local_data() {
            let source = file.source.clone();
            let name = transfer::suggested_name(file.download_name());
            let picker = desktop_ui::prompt_for_new_path(cx, Path::new("."), &name);
            let work = async move {
                let Ok(selected) = picker.await else {
                    return Ok(None);
                };
                let Some(path) = selected? else {
                    return Ok(None);
                };
                let directory = path.parent().context("Choose a directory")?.to_owned();
                let staged = source.stage_local(directory).await?;
                tokio::task::spawn_blocking(move || {
                    staged.persist(&path)?;
                    Ok(Some(path))
                })
                .await?
            };
            desktop_ui::run(cx, work, |pane, result, cx| {
                pane.media.error = transfer::reveal(result, cx);
            })
            .detach();
            return;
        }
        match file.source.url() {
            Ok(url) => transfer::download(
                self.client.clone(),
                url,
                file.download_name(),
                cx,
                |pane, result, cx| {
                    pane.media.error = transfer::reveal(result, cx);
                },
            ),
            Err(error) => window.push_notification(Notification::error(error.to_string()), cx),
        }
    }
}

impl Source {
    fn clipboard_item(&self, name: &str) -> Result<clipboard::Item> {
        match self {
            Self::Device(file) => Ok(clipboard::Item::device(file.clone(), name)),
            _ => Ok(clipboard::Item::file(self.url()?, name)),
        }
    }

    fn local_data(&self) -> bool {
        matches!(self, Self::Inline(_) | Self::Device(_))
    }

    async fn stage_local(self, directory: PathBuf) -> Result<tempfile::TempPath> {
        match self {
            Self::Device(file) => file.stage(directory).await,
            Self::Inline(uri) => {
                tokio::task::spawn_blocking(move || stage_inline(&uri, &directory)).await?
            }
            _ => anyhow::bail!("No local attachment data"),
        }
    }
}

async fn download(client: desktop_core::Client, source: Source, name: String) -> Result<PathBuf> {
    let directory = dirs::download_dir().context("No Downloads folder. Use Save As instead.")?;
    let staged = if source.local_data() {
        source.stage_local(directory.clone()).await?
    } else {
        transfer::stage(client, source.url()?, directory.clone()).await?
    };
    tokio::task::spawn_blocking(move || transfer::place(staged, &directory, &name)).await?
}

fn stage_inline(uri: &str, directory: &Path) -> Result<tempfile::TempPath> {
    let image = inline_image(uri)?;
    let mut staged = tempfile::NamedTempFile::new_in(directory)?;
    staged.write_all(&image.bytes)?;
    Ok(staged.into_temp_path())
}

#[derive(Clone)]
pub(crate) enum Download {
    Running,
    Saved(PathBuf),
    Failed(String),
}

struct Entry {
    source: Source,
    status: Download,
    expiry: Option<Task<()>>,
}

#[derive(Default)]
pub(crate) struct Downloads(Vec<Entry>);

impl Downloads {
    pub(super) fn running(&self) -> bool {
        self.0
            .iter()
            .any(|entry| matches!(entry.status, Download::Running))
    }

    pub fn status(&self, source: &Source) -> Option<&Download> {
        self.0
            .iter()
            .find(|entry| &entry.source == source)
            .map(|entry| &entry.status)
    }

    fn busy(&self, source: &Source) -> bool {
        matches!(self.status(source), Some(Download::Running))
    }

    fn start(&mut self, source: Source) {
        self.0.retain(|entry| entry.source != source);
        self.0.push(Entry {
            source,
            status: Download::Running,
            expiry: None,
        });
    }

    fn finish(&mut self, source: Source, status: Download, cx: &mut Context<TranscriptPane>) {
        let Some(entry) = self.0.iter_mut().find(|entry| entry.source == source) else {
            return;
        };
        let seconds = if matches!(status, Download::Saved(_)) {
            5
        } else {
            10
        };
        entry.status = status;
        entry.expiry = Some(cx.spawn(async move |weak, cx| {
            cx.background_executor()
                .timer(Duration::from_secs(seconds))
                .await;
            let _ = weak.update(cx, |pane, cx| {
                pane.media
                    .downloads
                    .0
                    .retain(|entry| entry.source != source);
                cx.notify();
            });
        }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_downloads_keep_original_bytes_and_do_not_replace_existing_files() {
        let directory = tempfile::tempdir().unwrap();
        let parent = directory.path();
        let uri = "data:image/svg+xml;base64,PHN2Zy8+";
        let existing = parent.join("Image.svg");
        std::fs::write(&existing, b"first").unwrap();
        let staged = stage_inline(uri, parent).unwrap();
        let saved = transfer::place(staged, parent, "Image.svg").unwrap();
        assert_eq!(saved, parent.join("Image 2.svg"));
        assert_eq!(std::fs::read(saved).unwrap(), b"<svg/>");
        assert_eq!(std::fs::read(existing).unwrap(), b"first");
        assert!(stage_inline("data:image/png;base64,?", parent).is_err());
        assert_eq!(std::fs::read_dir(parent).unwrap().count(), 2);
    }
}
