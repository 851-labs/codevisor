use super::{Launcher, Owner, Preview, StagedFile, files};
use desktop_chat::{remove_attachment_button, staged_attachment_face};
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
        if self.readonly()
            || self.attachments.preview.is_some()
            || !self.attachments.current(owner, &self.draft)
        {
            return;
        }
        let Some(index) = item.position(&self.draft.files) else {
            return;
        };
        let file = self.draft.files.remove(index);
        if !self.draft.files.contains(&file) {
            self.attachments.loading.get_mut().remove(&file);
            if let Some((_, Preview::Picture(image))) = self.attachments.previews.remove(&file) {
                cx.drop_image(image, None);
            }
        }
        self.save_draft(cx);
        if !self.draft.files.iter().any(|current| current.id == file.id) {
            self.send_error
                .take_if(|error| *error == file.reattach_message());
            files::discard_staged(&self.draft.store, vec![file]);
        }
        self.focus(window, cx);
        cx.notify();
    }

    pub(in crate::launch) fn thumbnails(&self, cx: &Context<Self>) -> Stateful<Div> {
        desktop_chat::attachment_strip(&self.attachments.scroll).children(
            self.draft
                .files
                .iter()
                .enumerate()
                .map(|(i, file)| self.thumbnail(i, file, cx)),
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
            .when(!self.readonly(), |d| {
                d.cursor_pointer()
                    .tab_index(0)
                    .focus_visible(|s| s.border_2().border_color(cx.theme().ring))
                    .on_click(cx.listener(move |this, _, window, cx| {
                        cx.stop_propagation();
                        this.preview_attachment(&preview_owner, &expected, window, cx);
                    }))
            });
        let remove = (!self.readonly()).then(|| {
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
