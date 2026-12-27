use super::{Launcher, Owner, Preview, StagedFile, copying::Ticket, files};
use desktop_chat::{remove_attachment_button, staged_attachment_face};
use desktop_ui::Activate;
use gpui::{Context, Div, ElementId, Role, SharedString, Stateful, Window, prelude::*};
use gpui_component::{ActiveTheme, tooltip::Tooltip};

#[derive(Clone)]
pub(super) struct Item {
    pub(super) file: StagedFile,
    index: usize,
}

impl Item {
    fn id(&self) -> ElementId {
        (SharedString::from(self.file.id.to_string()), self.index).into()
    }

    pub(super) fn position(&self, files: &[StagedFile]) -> Option<usize> {
        (files.get(self.index) == Some(&self.file)).then_some(self.index)
    }
}

impl Launcher {
    fn remove(&mut self, owner: &Owner, item: &Item, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_edit_files()
            || self.attachments.preview.is_some()
            || !self.attachments.current(owner, &self.draft)
        {
            return;
        }
        let Some(index) = item.position(self.active_files()) else {
            return;
        };
        let file = self
            .attachment_field()
            .files_mut(&mut self.draft)
            .remove(index);
        if !self.active_files().contains(&file) {
            self.attachments.forget_preview(&file, cx);
        }
        self.save_draft(cx);
        if !self
            .active_files()
            .iter()
            .any(|current| current.id == file.id)
        {
            self.send_error
                .take_if(|error| *error == file.reattach_message());
            files::discard_staged(&self.draft.store, vec![file]);
        }
        self.focus(window, cx);
        cx.notify();
    }

    pub(in crate::launch) fn opening_thumbnails(&self, cx: &Context<Self>) -> Option<Div> {
        let files = &self.draft.files;
        let mut preparing = self.attachments.opening_names().peekable();
        if files.is_empty() && preparing.peek().is_none() {
            return None;
        }
        Some(
            desktop_ui::row()
                .min_w_0()
                .max_w_full()
                .justify_end()
                .flex_wrap()
                .gap(gpui::px(8.))
                .children(files.iter().map(|file| {
                    let image = match self.attachments.preview_for(&self.draft, file) {
                        Some(Preview::Picture(image)) => Some(image),
                        _ => None,
                    };
                    staged_attachment_face(file.label(), image, cx).flex_none()
                }))
                .children(
                    preparing
                        .map(|name| desktop_chat::preparing_attachment_face(name, cx).flex_none()),
                ),
        )
    }

    pub(in crate::launch) fn has_thumbnails(&self) -> bool {
        !self.active_files().is_empty() || self.staging_here()
    }

    pub(in crate::launch) fn thumbnails(&self, cx: &Context<Self>) -> Stateful<Div> {
        desktop_chat::attachment_strip(&self.attachments.scroll)
            .children(
                self.active_files()
                    .iter()
                    .enumerate()
                    .map(|(i, file)| self.thumbnail(i, file, cx)),
            )
            .when(self.staging_here(), |strip| {
                let base = self.active_files().len();
                strip.children(
                    self.attachments
                        .tickets()
                        .enumerate()
                        .map(|(index, ticket)| self.preparing_tile(base + index, ticket, cx)),
                )
            })
    }

    fn preparing_tile(
        &self,
        index: usize,
        ticket: &Ticket,
        cx: &Context<Self>,
    ) -> impl IntoElement + use<> {
        let owner = self.attachments.owner(&self.draft);
        let id = ticket.id;
        let status = format!("Preparing {}", ticket.name);
        let face = desktop_chat::preparing_attachment_face(&ticket.name, cx)
            .id(("preparing-file", index))
            .role(Role::Status)
            .aria_label(status.clone())
            .tooltip(move |w, cx| Tooltip::new(status.clone()).build(w, cx));
        let remove = self.can_edit_files().then(|| {
            remove_attachment_button(index, &ticket.name, cx).on_activate(cx.listener(
                move |this, _, window, cx| {
                    cx.stop_propagation();
                    this.remove_copy(&owner, id, window, cx);
                },
            ))
        });
        desktop_chat::attachment_tile(
            SharedString::from(id.to_string()).into(),
            index,
            &self.attachments.scroll,
            face,
            remove,
        )
    }

    fn thumbnail(
        &self,
        index: usize,
        file: &StagedFile,
        cx: &Context<Self>,
    ) -> impl IntoElement + use<> {
        let name = file.label().to_owned();
        let preview = self.attachments.preview_for(&self.draft, file);
        let owner = self.attachments.owner(&self.draft);
        let preview_owner = owner.clone();
        let item = Item {
            index,
            file: file.clone(),
        };
        let expected = item.clone();
        let id = item.id();
        let image = match preview {
            Some(Preview::Picture(image)) => Some(image),
            _ => None,
        };
        let cell = staged_attachment_face(&name, image, cx)
            .id(("preview-attachment", index))
            .role(Role::Button)
            .aria_label(format!("Preview {name}"))
            .tooltip(move |w, cx| Tooltip::new(name.clone()).build(w, cx))
            .when(self.can_edit_files(), |d| {
                d.cursor_pointer()
                    .tab_index(0)
                    .focus_visible(|s| s.border_2().border_color(cx.theme().ring))
                    .on_click(cx.listener(move |this, _, window, cx| {
                        cx.stop_propagation();
                        this.preview_attachment(&preview_owner, &expected, window, cx);
                    }))
            });
        let remove = self.can_edit_files().then(|| {
            remove_attachment_button(index, file.label(), cx).on_click(cx.listener(
                move |this, _, window, cx| {
                    cx.stop_propagation();
                    this.remove(&owner, &item, window, cx);
                },
            ))
        });
        desktop_chat::attachment_tile(id, index, &self.attachments.scroll, cell, remove)
    }
}

#[cfg(test)]
mod tests {
    use super::{Item, StagedFile};
    use uuid::Uuid;

    fn file() -> StagedFile {
        StagedFile {
            id: Uuid::new_v4(),
            name: "notes.txt".into(),
        }
    }

    #[test]
    fn repeated_source_keeps_distinct_preview_and_removal_positions() {
        let repeated = file();
        let first = Item {
            file: repeated.clone(),
            index: 0,
        };
        let second = Item {
            file: repeated.clone(),
            index: 2,
        };
        let files = [repeated.clone(), file(), repeated];
        assert_ne!(first.id(), second.id());
        assert_eq!(first.position(&files), Some(0));
        assert_eq!(second.position(&files), Some(2));
    }

    #[test]
    fn late_control_does_not_act_after_an_earlier_removal_or_replacement() {
        let target = Item {
            file: file(),
            index: 1,
        };
        assert_eq!(target.position(&[file(), target.file.clone()]), Some(1));
        assert_eq!(target.position(std::slice::from_ref(&target.file)), None);
        assert_eq!(target.position(&[file(), file()]), None);
    }
}
