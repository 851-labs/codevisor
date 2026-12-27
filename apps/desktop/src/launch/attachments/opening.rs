use super::{
    ActiveDraft, Attachments, Field, Launcher, Owner, StagedFile,
    thumbnail::{Item, Placement},
};
use crate::launch::{Target, pending::Slot};
use desktop_chat::composer;
use desktop_core::{ConnectionId, download_name::is_portable_component};
use desktop_transcript::StagedAttachments;
use gpui::{
    App, Context, ElementId, Entity, Role, Subscription, WeakEntity, Window, div, prelude::*, px,
};
use std::rc::Rc;

#[cfg(feature = "ui-frames")]
mod frame;
#[cfg(test)]
mod tests;

struct Opening {
    owner: Owner,
    connection: ConnectionId,
    machine: String,
    storage: String,
    slot: Option<Slot>,
    target: Target,
    session: String,
    message: String,
    goal: bool,
    text: String,
    files: Vec<StagedFile>,
    preparing: Option<uuid::Uuid>,
}

pub(super) struct OpeningPreview {
    opening: Rc<Opening>,
    _presence: Subscription,
}

impl Opening {
    fn chip_id(&self, item: &Item) -> ElementId {
        let source = self.slot.as_ref().map_or_else(
            || self.target.pane().unwrap_or_default().to_owned(),
            |slot| slot.id.to_string(),
        );
        let name = format!(
            "preview-opening-attachment-{source}-{}-{}-{}",
            self.session,
            self.message,
            item.file.label()
        );
        (item.id(), name).into()
    }

    fn capture(
        attachments: &Attachments,
        draft: &ActiveDraft,
        connection: ConnectionId,
        text: String,
    ) -> Option<Self> {
        let session = draft.identity.pending_session()?;
        if !attachments.opening_available()
            || session.is_empty()
            || draft.identity.message().is_empty()
            || draft.files.is_empty()
            || draft.slot.is_some() == draft.target.pane().is_some()
        {
            return None;
        }
        let opening = Self {
            owner: attachments.owner(draft),
            connection,
            machine: draft.machine.clone(),
            storage: draft.storage.clone(),
            slot: draft.slot.clone(),
            target: draft.target.clone(),
            session: session.to_owned(),
            message: draft.identity.message().to_owned(),
            goal: draft.goal,
            text,
            files: draft.files.clone(),
            preparing: attachments.opening,
        };
        opening.confirmed(draft).then_some(opening)
    }

    fn confirmed(&self, draft: &ActiveDraft) -> bool {
        draft.saved().is_some_and(|saved| {
            saved.identity == draft.identity
                && saved.text == self.text
                && saved.expected_files == draft.expected_files
                && draft.owns_files(&saved)
        })
    }

    fn same_message(
        &self,
        attachments: &Attachments,
        draft: &ActiveDraft,
        connection: Option<ConnectionId>,
        text: &str,
    ) -> bool {
        attachments.same_session(&self.owner, draft)
            && Some(self.connection) == connection
            && self.machine == draft.machine
            && self.storage == draft.storage
            && self.slot == draft.slot
            && self.target == draft.target
            && Some(self.session.as_str()) == draft.identity.pending_session()
            && self.message == draft.identity.message()
            && self.goal == draft.goal
            && self.text == text
            && self.confirmed(draft)
    }

    fn current(
        &self,
        attachments: &Attachments,
        draft: &ActiveDraft,
        connection: Option<ConnectionId>,
        text: &str,
    ) -> bool {
        attachments.opening_available()
            && self.preparing == attachments.opening
            && self.files == draft.files
            && self.same_message(attachments, draft, connection, text)
    }

    fn gallery(
        &self,
        attachments: &Attachments,
        draft: &ActiveDraft,
        connection: Option<ConnectionId>,
        text: &str,
        item: &Item,
    ) -> Option<StagedAttachments> {
        if !self.current(attachments, draft, connection, text) {
            return None;
        }
        Field::Opening.gallery(draft, item.position(&self.files)?)
    }
}

impl Attachments {
    fn opening_available(&self) -> bool {
        if self.picking {
            return false;
        }
        match self.opening {
            Some(_) => self.ready.is_some() && self.opening_names().next().is_some(),
            None => self.ready.is_none(),
        }
    }
}

impl Launcher {
    pub(in crate::launch) fn opening_thumbnails(
        &self,
        cx: &Context<Self>,
    ) -> Option<impl IntoElement + use<>> {
        if self.draft.files.is_empty() && self.attachments.opening_names().next().is_none() {
            return None;
        }
        Some(OpeningRow(cx.weak_entity()))
    }

    fn can_preview_opening(&self) -> bool {
        self.writing_follow_up() && self.menu.is_none() && !self.runner_destination()
    }

    fn opening_selection(&self, cx: &App) -> Option<Rc<Opening>> {
        if !self.can_preview_opening() {
            return None;
        }
        Opening::capture(
            &self.attachments,
            &self.draft,
            self.connection()?,
            composer::prompt(self.editor.read(cx)),
        )
        .map(Rc::new)
    }

    pub(super) fn opening_preview_current(&self, cx: &App) -> bool {
        let Some(preview) = &self.attachments.opening_preview else {
            return true;
        };
        self.following_active()
            && !self.runner_destination()
            && preview.opening.current(
                &self.attachments,
                &self.draft,
                self.connection(),
                &composer::prompt(self.editor.read(cx)),
            )
    }

    pub(in crate::launch) fn validate_opening_preview(&mut self, cx: &App) {
        if !self.opening_preview_current(cx) {
            self.attachments.close_opening_preview();
            self.attachments.resume_chat();
        }
    }

    fn preview_opening(
        &mut self,
        opening: &Rc<Opening>,
        item: &Item,
        row: &Entity<()>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.can_preview_opening()
            || !self.focus.is_rendered(window)
            || window.has_active_prompt()
        {
            return;
        }
        let Some(group) = opening.gallery(
            &self.attachments,
            &self.draft,
            self.connection(),
            &composer::prompt(self.editor.read(cx)),
            item,
        ) else {
            return;
        };
        let preview = cx.new(|cx| group.into_view(self.client.clone(), window, cx));
        let id = preview.entity_id();
        let presence = cx.observe_release(row, move |this, _, cx| {
            if this
                .attachments
                .preview
                .as_ref()
                .is_some_and(|view| view.entity_id() == id)
            {
                this.attachments.close_opening_preview();
                this.attachments.resume_chat();
                cx.notify();
            }
        });
        let guard = OpeningPreview {
            opening: opening.clone(),
            _presence: presence,
        };
        if opening.preparing.is_some() {
            let expected = opening.clone();
            let row = row.downgrade();
            cx.observe_release_in(&preview, window, move |this, view, window, cx| {
                if view.attachment_preview_open()
                    && row.upgrade().is_some()
                    && this.can_preview_opening()
                    && this.focus.contains_focused(window, cx)
                    && !window.has_active_prompt()
                    && this.draft.files.starts_with(&expected.files)
                    && expected.same_message(
                        &this.attachments,
                        &this.draft,
                        this.connection(),
                        &composer::prompt(this.editor.read(cx)),
                    )
                {
                    this.focus(window, cx);
                }
            })
            .detach();
        }
        self.present_preview(preview, Some(guard), window, cx);
    }
}

#[derive(IntoElement)]
struct OpeningRow(WeakEntity<Launcher>);

impl RenderOnce for OpeningRow {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let Some(view) = self.0.upgrade() else {
            return div();
        };
        let row = window
            .use_keyed_state(("opening-attachments", view.entity_id()), cx, |_, _| ())
            .downgrade();
        let launcher = view.read(cx);
        #[cfg(feature = "ui-frames")]
        if launcher.client.is_worktree_preview() {
            launcher.attachments.frame_row.replace(Some(row.clone()));
        }
        let opening = launcher.opening_selection(cx);
        let chips = launcher
            .draft
            .files
            .iter()
            .enumerate()
            .map(|(index, file)| {
                let owner = self.0.clone();
                let row = row.clone();
                let opening = opening
                    .clone()
                    .filter(|_| is_portable_component(&file.name));
                let item = Item::new(index, file);
                let id = opening.as_ref().map_or_else(
                    || (item.id(), "locked-opening-attachment").into(),
                    |opening| opening.chip_id(&item),
                );
                launcher
                    .preview_face(
                        Placement::Message,
                        id,
                        file,
                        opening.is_some(),
                        cx,
                        move |_, window, cx| {
                            cx.stop_propagation();
                            let (Some(opening), Some(row)) = (&opening, row.upgrade()) else {
                                return;
                            };
                            let _ = owner.update(cx, |this, cx| {
                                this.preview_opening(opening, &item, &row, window, cx);
                            });
                        },
                    )
                    .flex_none()
            });
        let preparing = launcher
            .attachments
            .opening_names()
            .enumerate()
            .map(|(index, name)| {
                desktop_chat::preparing_attachment_face(name, cx)
                    .id(("preparing-opening-attachment", index))
                    .role(Role::Status)
                    .aria_label(format!("Preparing {name}"))
                    .flex_none()
            });
        desktop_ui::column()
            .min_w_0()
            .max_w_full()
            .items_end()
            .gap(px(8.))
            .children(chips)
            .children(preparing)
    }
}
