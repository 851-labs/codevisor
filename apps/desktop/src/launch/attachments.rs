use super::{
    ActiveDraft, Launcher, Promotion,
    files::{self, PendingFiles, Preview, Source, StagedFile},
};
use crate::controls::tool;
use desktop_ui::{column, icon, row, run};
use gpui::{
    Anchor, ClipboardEntry, ClipboardItem, Context, Div, ObjectFit, PathPromptOptions, Role,
    Stateful, Task, Window, div, img, prelude::*, px,
};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::{Button, ButtonVariants},
    menu::{DropdownMenu, PopupMenuItem},
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;
use std::{cell::RefCell, collections::HashMap, path::PathBuf, sync::Arc};
use uuid::Uuid;

const LIMIT: usize = 10;
const RUNNER_ATTACHMENTS_UNAVAILABLE: &str =
    "This sandbox accepts text only. Paste text without files or images.";

#[derive(Default)]
pub(super) struct Attachments {
    session: Arc<()>,
    staging: Option<Batch>,
    pub error: Option<String>,
    queued: Vec<Source>,
    loading: RefCell<HashMap<StagedFile, Task<()>>>,
    previews: HashMap<StagedFile, (PathBuf, Preview)>,
    pub preview: Option<Uuid>,
}

#[derive(Clone)]
struct Owner {
    session: Arc<()>,
    directory: PathBuf,
}

struct Batch {
    _task: Task<()>,
    count: usize,
}

impl Attachments {
    pub fn staging(&self) -> bool {
        self.staging.is_some()
    }

    fn owner(&self, draft: &ActiveDraft) -> Owner {
        Owner {
            session: self.session.clone(),
            directory: draft.store.attachments.clone(),
        }
    }

    fn current(&self, owner: &Owner, draft: &ActiveDraft) -> bool {
        Arc::ptr_eq(&self.session, &owner.session)
            && owner.directory == draft.store.attachments
            && draft.owns_attachments()
    }

    fn finish_preview(
        &mut self,
        owner: &Owner,
        draft: &ActiveDraft,
        file: StagedFile,
        preview: Preview,
    ) {
        if !self.current(owner, draft) || !draft.files.contains(&file) {
            return;
        }
        self.loading.get_mut().remove(&file);
        self.previews
            .insert(file, (owner.directory.clone(), preview));
    }

    fn preview_for(&self, draft: &ActiveDraft, file: &StagedFile) -> Option<&Preview> {
        let (directory, preview) = self.previews.get(file)?;
        (directory == &draft.store.attachments).then_some(preview)
    }
}

impl ActiveDraft {
    fn owns_attachments(&self) -> bool {
        match self.saved() {
            Some(saved) => saved.files == self.files,
            None => self.slot.is_none() && self.files.is_empty(),
        }
    }
}

fn clipboard_files(item: &ClipboardItem, runner: bool) -> Result<Vec<Source>, &'static str> {
    let mut sources = Vec::new();
    for entry in item.entries() {
        match entry {
            ClipboardEntry::String(_) => {}
            _ if runner => return Err(RUNNER_ATTACHMENTS_UNAVAILABLE),
            ClipboardEntry::Image(image) => sources.push(Source::Image(image.clone())),
            ClipboardEntry::ExternalPaths(paths) => {
                sources.extend(paths.paths().iter().cloned().map(Source::File))
            }
        }
    }
    Ok(sources)
}

impl Launcher {
    pub(super) fn attach_button(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let owner = cx.weak_entity();
        Button::new("attach")
            .ghost()
            .xsmall()
            .size(px(26.))
            .rounded(px(13.))
            .accessibility_label("Attach")
            .tooltip("Attach")
            .child(icon(IconName::Plus, 14.).text_color(cx.theme().muted_foreground))
            .disabled(self.readonly())
            .dropdown_menu_with_anchor(Anchor::BottomLeft, move |menu, _, _| {
                let choice = |label: &'static str, glyph: IconName, photos| {
                    let owner = owner.clone();
                    PopupMenuItem::new(label)
                        .icon(glyph)
                        .on_click(move |_, window, cx| {
                            let _ = owner.update(cx, |this, cx| this.attach(photos, window, cx));
                        })
                };
                menu.item(choice("Photos", IconName::Image, true))
                    .item(choice("Files", IconName::File, false))
            })
            .on_open_change(cx.listener(|this, open: &bool, _, cx| {
                if *open {
                    this.dismiss_commands(cx);
                }
            }))
    }

    fn attach(&mut self, photos: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.readonly() || self.runner_destination() {
            return;
        }
        let owner = self.attachments.owner(&self.draft);
        let slot = self.draft.slot.as_ref().map(|slot| slot.id);
        let paths = cx.prompt_for_paths(PathPromptOptions {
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
            let Ok(result) = paths.await else { return };
            let _ = weak.update_in(cx, |this, window, cx| {
                if !this.attachments.current(&owner, &this.draft)
                    || slot != this.draft.slot.as_ref().map(|slot| slot.id)
                    || this.readonly()
                {
                    return;
                }
                match result {
                    Ok(Some(paths)) => {
                        let (valid, rejected): (Vec<_>, Vec<_>) = paths
                            .into_iter()
                            .partition(|path| !photos || files::image_format(path).is_some());
                        this.add_files(valid, window, cx);
                        if !rejected.is_empty() && !this.runner_destination() {
                            this.attachments.error =
                                Some("Choose an image or use Files to attach other items.".into());
                            cx.notify();
                        }
                    }
                    Ok(None) => {}
                    Err(error) => {
                        this.attachments.error = Some(error.to_string());
                        cx.notify();
                    }
                }
            });
        })
        .detach();
    }

    pub(super) fn paste(&mut self, item: &ClipboardItem, cx: &mut Context<Self>) -> bool {
        match clipboard_files(item, self.runner_destination()) {
            Ok(sources) if sources.is_empty() => return false,
            Ok(sources) => self.queue_files(sources, cx),
            Err(message) => {
                self.attachments.error = Some(message.into());
                cx.notify();
            }
        }
        true
    }

    pub(super) fn add_files(
        &mut self,
        paths: Vec<PathBuf>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.queue_files(paths.into_iter().map(Source::File).collect(), cx);
        self.focus(window, cx);
    }

    fn queue_files(&mut self, mut sources: Vec<Source>, cx: &mut Context<Self>) {
        if self.runner_destination() {
            self.attachments.error = Some(RUNNER_ATTACHMENTS_UNAVAILABLE.into());
            cx.notify();
            return;
        }
        if self.readonly() || sources.is_empty() || !self.draft.owns_attachments() {
            return;
        }
        let mut seen = std::collections::HashSet::new();
        sources.retain(|source| match source {
            Source::File(path) => seen.insert(path.clone()),
            Source::Image(_) => true,
        });
        let count = self.draft.files.len()
            + self
                .attachments
                .staging
                .as_ref()
                .map_or(0, |batch| batch.count)
            + self.attachments.queued.len();
        if count + sources.len() > LIMIT {
            self.attachments.error = Some(format!("Attach up to {LIMIT} files per message."));
            cx.notify();
            return;
        }
        self.attachments.error = None;
        self.attachments.queued.extend(sources);
        self.stage_next(cx);
    }

    fn stage_next(&mut self, cx: &mut Context<Self>) {
        if self.attachments.staging() || self.attachments.queued.is_empty() {
            return;
        }
        let sources = std::mem::take(&mut self.attachments.queued);
        let count = sources.len();
        let owner = self.attachments.owner(&self.draft);
        let task = run(
            cx,
            files::prepare(owner.directory.clone(), sources),
            move |this, result, cx| {
                if !Arc::ptr_eq(&this.attachments.session, &owner.session) {
                    return;
                }
                this.attachments.staging = None;
                if !this.attachments.current(&owner, &this.draft)
                    || matches!(this.promotion, Promotion::Locked)
                {
                    this.attachments.queued.clear();
                    return;
                }
                if let Err(error) = result.and_then(|pending| this.accept_files(pending, cx)) {
                    this.attachments.error = Some(error.to_string());
                }
                this.stage_next(cx);
            },
        );
        self.attachments.staging = Some(Batch { _task: task, count });
        cx.notify();
    }

    fn accept_files(
        &mut self,
        pending: PendingFiles,
        cx: &mut Context<Self>,
    ) -> anyhow::Result<()> {
        let files = pending.files()?;
        let count = self.draft.files.len();
        self.draft.files.extend_from_slice(&files);
        self.save_draft(cx);
        if !self.draft.owns_attachments() {
            self.draft.files.truncate(count);
            anyhow::bail!("This draft has changed.");
        }
        pending.keep();
        self.load_previews(&files, cx);
        Ok(())
    }

    pub(super) fn load_previews(&self, files: &[StagedFile], cx: &mut Context<Self>) {
        if files.is_empty() || !self.draft.owns_attachments() {
            return;
        }
        for file in files {
            let owner = self.attachments.owner(&self.draft);
            let directory = owner.directory.clone();
            let source = file.clone();
            let expected = file.clone();
            let task = run(
                cx,
                async move { source.preview(&directory).await },
                move |this, result, _| {
                    if !matches!(this.promotion, Promotion::Locked) {
                        this.attachments.finish_preview(
                            &owner,
                            &this.draft,
                            expected,
                            result.unwrap_or(Preview::Unavailable),
                        );
                    }
                },
            );
            self.attachments
                .loading
                .borrow_mut()
                .insert(file.clone(), task);
        }
    }

    fn remove(&mut self, owner: &Owner, file: &StagedFile, cx: &mut Context<Self>) {
        if self.readonly() || !self.attachments.current(owner, &self.draft) {
            return;
        }
        let Some(index) = self.draft.files.iter().position(|current| current == file) else {
            return;
        };
        self.draft.files.remove(index);
        if !self.draft.files.contains(file) {
            self.attachments.loading.get_mut().remove(file);
            self.attachments.previews.remove(file);
        }
        self.save_draft(cx);
        if !self.draft.files.iter().any(|current| current.id == file.id) {
            self.send_error
                .take_if(|error| *error == file.reattach_message());
            files::discard_staged(&self.draft.store, vec![file.clone()]);
        }
        cx.notify();
    }

    pub(super) fn thumbnails(&self, cx: &Context<Self>) -> Stateful<Div> {
        row()
            .id("attachments")
            .w_full()
            .gap(px(8.))
            .overflow_x_scroll()
            .children(
                self.draft
                    .files
                    .iter()
                    .enumerate()
                    .map(|(i, file)| self.thumbnail(i, file, cx)),
            )
    }

    fn thumbnail(&self, index: usize, file: &StagedFile, cx: &Context<Self>) -> Stateful<Div> {
        let id = file.id;
        let name = file.label().to_owned();
        let preview = self.attachments.preview_for(&self.draft, file);
        let owner = self.attachments.owner(&self.draft);
        let preview_owner = owner.clone();
        let expected = file.clone();
        let cell = column()
            .id(("attachment", index))
            .relative()
            .flex_none()
            .size(px(96.))
            .rounded(px(12.))
            .overflow_hidden()
            .bg(cx.theme().muted)
            .items_center()
            .justify_center()
            .gap(px(4.))
            .role(Role::Button)
            .aria_label(format!("Preview {name}"))
            .tooltip(move |w, cx| Tooltip::new(name.clone()).build(w, cx))
            .when(preview.is_some() && !self.readonly(), |d| {
                d.cursor_pointer()
                    .on_click(cx.listener(move |this, _, window, cx| {
                        if this.readonly()
                            || !this.attachments.current(&preview_owner, &this.draft)
                            || this.draft.files.iter().find(|current| current.id == id)
                                != Some(&expected)
                        {
                            return;
                        }
                        this.dismiss_commands(cx);
                        this.attachments.preview = Some(id);
                        this.focus(window, cx);
                        cx.notify();
                    }))
            });
        let cell = match preview {
            Some(Preview::Picture(image)) => {
                cell.child(img(image.clone()).size_full().object_fit(ObjectFit::Cover))
            }
            _ => cell.child(icon(IconName::File, 21.)).child(
                div()
                    .w_full()
                    .px(px(6.))
                    .text_center()
                    .text_size(px(11.))
                    .truncate()
                    .child(file.label().to_owned()),
            ),
        };
        let file = file.clone();
        cell.when(!self.readonly(), |cell| {
            cell.child(
                tool(("remove", index), "Remove attachment", IconName::X, cx)
                    .absolute()
                    .top(px(4.))
                    .right(px(4.))
                    .size(px(19.))
                    .bg(cx.theme().background.opacity(0.92))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.remove(&owner, &file, cx);
                    })),
            )
        })
    }

    pub(super) fn preview(&self, cx: &Context<Self>) -> Option<Stateful<Div>> {
        let id = self.attachments.preview?;
        let file = self.draft.files.iter().find(|f| f.id == id)?;
        let body = match self.attachments.preview_for(&self.draft, file)? {
            Preview::Picture(image) => img(image.clone())
                .flex_1()
                .w_full()
                .min_h_0()
                .object_fit(ObjectFit::Contain)
                .into_any_element(),
            Preview::Text(text) => div()
                .id("file-preview-text")
                .flex_1()
                .min_h_0()
                .overflow_y_scroll()
                .child(text.clone())
                .into_any_element(),
            Preview::File(size) => div().child(format!("{size} bytes")).into_any_element(),
            Preview::Unavailable if self.runner_destination() => div()
                .child("This file is unavailable. Remove it before sending.")
                .into_any_element(),
            Preview::Unavailable => div()
                .child("This file is unavailable. Reattach it before sending.")
                .into_any_element(),
        };
        Some(
            column()
                .id("attachment-preview")
                .absolute()
                .inset_0()
                .occlude()
                .p(px(24.))
                .gap_2()
                .bg(cx.theme().background.opacity(0.97))
                .child(
                    row()
                        .min_w_0()
                        .gap(px(8.))
                        .child(div().flex_1().truncate().child(file.label().to_owned()))
                        .child(tool("close-preview", "Close preview", IconName::X, cx)),
                )
                .child(body)
                .on_click(cx.listener(|this, _, window, cx| this.close_preview(window, cx))),
        )
    }

    pub(super) fn close_preview(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.attachments.preview = None;
        self.focus(window, cx);
        cx.notify();
    }
}

#[cfg(test)]
mod tests;
