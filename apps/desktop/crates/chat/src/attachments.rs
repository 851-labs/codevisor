use desktop_core::{Client, checked, segment};
use desktop_ui::{column, icon, row, run};
use gpui::{
    ClipboardEntry, ClipboardItem, Context, Entity, Image, ImageFormat, ObjectFit,
    PathPromptOptions, Task, Window, div, img, prelude::*, px,
};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use gpui_kit_assets::IconName;
use reqwest::Method;
use std::{path::PathBuf, sync::Arc};

use crate::{
    ChatPane, controls,
    session::Attachment,
    submission::Busy,
    upload::{MAX_FILES, upload_file, upload_image},
};

#[derive(Clone)]
enum Source {
    Path(PathBuf),
    Image(Arc<Image>),
}

pub(crate) enum Transfer {
    Uploading,
    Ready(Attachment),
    Failed(String),
}

pub(crate) struct Chip {
    name: String,
    source: Option<Source>,
    pub state: Transfer,
    preview: Option<Arc<Image>>,
    task: Option<Task<()>>,
}

impl Chip {
    pub(crate) fn attachment(&self) -> Option<&Attachment> {
        if let Transfer::Ready(a) = &self.state {
            Some(a)
        } else {
            None
        }
    }
    pub(crate) fn error(&self) -> Option<&str> {
        if let Transfer::Failed(err) = &self.state {
            Some(err)
        } else {
            None
        }
    }
    pub(crate) fn start(&mut self, client: Client, cx: &mut Context<Self>) {
        let Some(source) = self.source.clone() else {
            return;
        };
        self.state = Transfer::Uploading;
        let name = self.name.clone();
        let sender = client.clone();
        self.task = Some(run(
            cx,
            async move {
                match source {
                    Source::Path(path) => upload_file(&sender, &path).await,
                    Source::Image(image) => upload_image(&sender, &name, &image).await,
                }
            },
            move |this, result, cx| match result {
                Ok(file) => {
                    this.source = None;
                    this.state = Transfer::Ready(file);
                    this.preview(client, cx);
                }
                Err(err) => this.state = Transfer::Failed(err.to_string()),
            },
        ));
        cx.notify();
    }
    fn preview(&mut self, client: Client, cx: &mut Context<Self>) {
        let Some(file) = self.attachment().filter(|f| f.kind == "image") else {
            return;
        };
        let path = format!("/v1/files/{}?preview=1", segment(&file.file_id));
        self.task = Some(run(
            cx,
            async move {
                let response = checked(client.request(Method::GET, &path)?.send().await?).await?;
                let format = response
                    .headers()
                    .get(reqwest::header::CONTENT_TYPE)
                    .and_then(|s| s.to_str().ok())
                    .and_then(|s| ImageFormat::from_mime_type(s.split(';').next()?))
                    .unwrap_or(ImageFormat::Jpeg);
                let bytes = response.bytes().await?;
                Ok(Arc::new(Image::from_bytes(format, bytes.to_vec())))
            },
            |this, result, _| this.preview = result.ok(),
        ));
    }
}

impl ChatPane {
    pub(crate) fn observe_file(chip: &Entity<Chip>, cx: &mut Context<Self>) {
        cx.observe(chip, |this, _, cx| {
            this.attachments_changed(cx);
        })
        .detach();
    }
    pub(crate) fn uploaded(&self, file: Attachment, cx: &mut Context<Self>) -> Entity<Chip> {
        let entity = cx.new(|cx| {
            let mut chip = Chip {
                name: file.name.clone(),
                state: Transfer::Ready(file),
                source: None,
                preview: None,
                task: None,
            };
            chip.preview(self.api.client.clone(), cx);
            chip
        });
        Self::observe_file(&entity, cx);
        entity
    }
    pub(crate) fn browse(&mut self, photos: bool, window: &mut Window, cx: &mut Context<Self>) {
        let dialog = cx.prompt_for_paths(PathPromptOptions {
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
        });
        cx.spawn_in(window, async move |weak, cx| {
            let Ok(result) = dialog.await else {
                return;
            };
            let _ = weak.update_in(cx, |this, window, cx| {
                match result {
                    Ok(Some(paths)) => {
                        for path in paths {
                            if photos
                                && !mime_guess::from_path(&path)
                                    .first_or_octet_stream()
                                    .essence_str()
                                    .starts_with("image/")
                            {
                                this.error = Some(
                                    "Choose an image or use Files to attach other items.".into(),
                                );
                            } else {
                                this.add(Source::Path(path), window, cx);
                            }
                        }
                        this.focus_editor(window, cx);
                    }
                    Ok(None) => {}
                    Err(err) => this.error = Some(err.to_string()),
                }
                cx.notify();
            });
        })
        .detach();
    }
    pub(crate) fn dropped(
        &mut self,
        paths: &[PathBuf],
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        for path in paths {
            self.add(Source::Path(path.clone()), window, cx);
        }
        self.focus_editor(window, cx);
    }
    pub(crate) fn paste(
        &mut self,
        item: &ClipboardItem,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let mut consumed = false;
        for entry in item.entries() {
            match entry {
                ClipboardEntry::Image(image) => {
                    self.add(Source::Image(Arc::new(image.clone())), window, cx)
                }
                ClipboardEntry::ExternalPaths(paths) => {
                    for path in paths.paths() {
                        self.add(Source::Path(path.clone()), window, cx);
                    }
                }
                _ => continue,
            }
            consumed = true;
        }
        consumed
    }
    fn add(&mut self, source: Source, window: &mut Window, cx: &mut Context<Self>) {
        if self.saving() || self.draft.revising() {
            return;
        }
        if self.files.len() >= MAX_FILES {
            self.error = Some(format!("Attach up to {MAX_FILES} files per message."));
            cx.notify();
            return;
        }
        let name = match &source {
            Source::Path(path) => path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            Source::Image(image) => format!("Pasted Image.{}", image.format.extension()),
        };
        let chip = cx.new(|cx| {
            let mut chip = Chip {
                name,
                source: Some(source),
                state: Transfer::Uploading,
                preview: None,
                task: None,
            };
            chip.start(self.api.client.clone(), cx);
            chip
        });
        cx.observe_in(&chip, window, |this, _, window, cx| {
            this.attachments_changed(cx);
            if this.busy == Some(Busy::Uploading) {
                this.save_queue_edit(window, cx);
            }
        })
        .detach();
        self.files.push(chip);
        cx.notify();
    }
    pub(crate) fn attachment_preview(&self, cx: &mut Context<Self>) -> Option<impl IntoElement> {
        let chip = self.preview.as_ref()?.read(cx);
        let image = chip.preview.clone()?;
        Some(
            column()
                .id("attachment-preview")
                .absolute()
                .inset_0()
                .occlude()
                .p(px(24.))
                .bg(cx.theme().background.opacity(0.97))
                .child(
                    row()
                        .min_w_0()
                        .gap(px(8.))
                        .child(div().flex_1().truncate().child(chip.name.clone()))
                        .child(controls::tool(
                            "close-preview",
                            IconName::X,
                            "Close preview",
                            cx,
                        )),
                )
                .child(
                    img(image)
                        .flex_1()
                        .w_full()
                        .min_h_0()
                        .object_fit(ObjectFit::Contain),
                )
                .on_click(cx.listener(|this, _, _, cx| {
                    this.preview = None;
                    cx.notify();
                })),
        )
    }

    pub(crate) fn thumbnails(&self, cx: &mut Context<Self>) -> impl IntoElement {
        row()
            .id("attachments")
            .w_full()
            .gap(px(8.))
            .overflow_x_scroll()
            .children(
                self.files
                    .iter()
                    .enumerate()
                    .map(|(index, file)| self.thumbnail(index, file, cx)),
            )
    }
    fn thumbnail(
        &self,
        index: usize,
        file: &Entity<Chip>,
        cx: &mut Context<Self>,
    ) -> gpui::Stateful<gpui::Div> {
        let chip = file.read(cx);
        let mut cell = column()
            .id(("file", index))
            .relative()
            .size(px(96.))
            .flex_none()
            .rounded(px(12.))
            .bg(cx.theme().muted)
            .items_center()
            .justify_center()
            .gap(px(4.))
            .overflow_hidden();
        if let Some(preview) = &chip.preview {
            let image = file.clone();
            cell = cell
                .cursor_pointer()
                .on_click(cx.listener(move |this, _, window, cx| {
                    this.preview = Some(image.clone());
                    this.focus_editor(window, cx);
                    cx.notify();
                }))
                .child(
                    img(preview.clone())
                        .size_full()
                        .object_fit(ObjectFit::Cover),
                );
        } else {
            cell = cell
                .child(match &chip.state {
                    Transfer::Uploading => controls::spinner().into_any_element(),
                    Transfer::Ready(_) => icon(IconName::File, 21.).into_any_element(),
                    Transfer::Failed(_) => {
                        let retry = file.clone();
                        controls::tool(
                            ("retry-file", index),
                            IconName::RefreshCw,
                            "Retry upload",
                            cx,
                        )
                        .text_color(cx.theme().danger)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            retry.update(cx, |chip, cx| chip.start(this.api.client.clone(), cx))
                        }))
                        .into_any_element()
                    }
                })
                .child(
                    div()
                        .w_full()
                        .px(px(6.))
                        .text_center()
                        .text_size(px(11.))
                        .truncate()
                        .child(chip.name.clone()),
                );
        }
        let tip = chip.error().unwrap_or(&chip.name).to_owned();
        let id = file.entity_id();
        cell.tooltip(move |w, cx| Tooltip::new(tip.clone()).build(w, cx))
            .child(
                controls::tool(("remove-file", index), IconName::X, "Remove attachment", cx)
                    .absolute()
                    .top(px(4.))
                    .right(px(4.))
                    .size(px(19.))
                    .bg(cx.theme().background.opacity(0.92))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        if !this.saving() {
                            this.files.retain(|f| f.entity_id() != id);
                            this.attachments_changed(cx);
                        }
                    })),
            )
    }
}
