use super::{Machines, Shell};
use crate::drafts::{Drafts, SuspendedChat};
use desktop_chat::{
    ComposerDraft, WakeMessage,
    composer::{self, QuoteLinks},
};
use desktop_ui::{column, row};
use gpui::{App, AppContext, Context, Div, Entity, Window, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::{Button, ButtonVariants},
    input::{InputEvent, TextareaState},
};
use uuid::Uuid;

pub(super) struct Composer {
    pub(super) address: SuspendedChat,
    editor: Option<Entity<TextareaState>>,
    saved: ComposerDraft,
    pub(super) queued: Vec<WakeMessage>,
    pub(super) error: Option<String>,
    single: bool,
}

impl Composer {
    pub(super) fn new(address: SuspendedChat) -> Self {
        Self {
            single: false,
            address,
            saved: ComposerDraft::default(),
            editor: None,
            queued: Vec::new(),
            error: None,
        }
    }

    pub(super) fn queued(&self) -> bool {
        !self.queued.is_empty()
    }

    fn pending_wake(&self) -> bool {
        self.single && self.queued()
    }

    pub(super) fn for_wake(address: SuspendedChat) -> Self {
        Self {
            single: true,
            ..Self::new(address)
        }
    }

    pub(super) fn focus(&self, w: &mut Window, cx: &mut Context<Shell>) {
        if let Some(editor) = &self.editor {
            editor.update(cx, |input, cx| input.focus(w, cx));
        }
    }

    fn save(&mut self, store: &Drafts, cx: &App) -> bool {
        let Some(editor) = &self.editor else {
            return false;
        };
        let (text, links) = QuoteLinks::capture(editor.read(cx));
        let draft = self.saved.clone().with_prompt(text, links);
        self.replace(store, draft)
    }

    fn replace(&mut self, store: &Drafts, draft: ComposerDraft) -> bool {
        if !self.address.save(store, &self.saved, &draft) {
            self.error = Some("The saved draft changed. Reopen the chat to review it.".into());
            return false;
        }
        self.saved = draft;
        self.error = None;
        true
    }

    fn can_send(&self, cx: &App) -> bool {
        self.editor.as_ref().is_some_and(|editor| {
            let field = editor.read(cx);
            !field.is_composing()
                && (self.saved.wake_files().next().is_some()
                    || field.text().chars().any(|ch| !ch.is_whitespace()))
        }) && !self.pending_wake()
    }
}

impl Composer {
    pub(super) fn mount(
        &mut self,
        id: Uuid,
        drafts: &Drafts,
        w: &mut Window,
        cx: &mut Context<Shell>,
    ) {
        if self.pending_wake() {
            return;
        }
        self.saved = self.address.draft(drafts);
        self.error = None;
        let Some((prompt, links)) = self.saved.wake_text(self.address.runner) else {
            self.editor = None;
            return;
        };
        let editor = cx.new(|cx| {
            let mut input = TextareaState::new(w, cx)
                .auto_grow(2, 6)
                .submit_on_enter(true)
                .placeholder("Write a message");
            if !prompt.is_empty() {
                input.set_value(links.restore(prompt.into()), w, cx);
                let end = input.text().len();
                input.set_selected_range(end..end, cx);
            }
            input
        });
        cx.subscribe_in(
            &editor,
            w,
            move |shell, editor, event: &InputEvent, w, cx| {
                let Some(composer) = shell.machines.active_composer(id) else {
                    return;
                };
                if composer.editor.as_ref() != Some(editor) || composer.pending_wake() {
                    return;
                }
                match event {
                    InputEvent::Change => {
                        composer.save(&shell.profile.read(cx).drafts, cx);
                        cx.notify();
                    }
                    InputEvent::PressEnter { shift: false, .. } => shell.queue_offline(id, w, cx),
                    _ => {}
                }
            },
        )
        .detach();
        self.editor = Some(editor);
    }

    pub(super) fn queue(&mut self, store: &Drafts, cx: &App) -> bool {
        if self.pending_wake() {
            return true;
        }
        if !self.can_send(cx) || !self.save(store, cx) {
            return false;
        }
        match self.address.queue(store, &self.saved) {
            Ok(message) => {
                self.queued.push(message);
                self.saved = ComposerDraft::default();
                self.editor = None;
                true
            }
            Err(error) => {
                self.error = Some(error.to_string());
                false
            }
        }
    }

    fn uploads(
        &self,
        id: Uuid,
        editor: &Entity<TextareaState>,
        cx: &Context<Shell>,
    ) -> impl IntoElement + use<> {
        let editor = editor.entity_id();
        let rows = self
            .saved
            .wake_files()
            .enumerate()
            .map(|(index, (key, name))| {
                let key = key.to_owned();
                let remove = Button::new(("wake-remove", index))
                    .ghost()
                    .small()
                    .label("Remove")
                    .accessibility_label(format!("Remove {name}"))
                    .on_click(cx.listener(move |shell, _, window, cx| {
                        let Some(composer) = shell.machines.active_composer(id) else {
                            return;
                        };
                        if composer
                            .editor
                            .as_ref()
                            .is_some_and(|input| input.entity_id() == editor)
                            && !composer.pending_wake()
                            && let Some(draft) = composer.saved.without_wake_file(index, &key)
                        {
                            composer.replace(&shell.profile.read(cx).drafts, draft);
                            composer.focus(window, cx);
                            cx.notify();
                        }
                    }));
                row()
                    .gap_2()
                    .items_center()
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .text_sm()
                            .child(name.to_owned()),
                    )
                    .child(remove)
            });
        column()
            .id("wake-uploads")
            .max_h(px(114.))
            .overflow_y_scroll()
            .gap_1()
            .children(rows)
    }

    pub(super) fn panel(
        &self,
        id: Uuid,
        title: &str,
        label: &'static str,
        cx: &Context<Shell>,
    ) -> Div {
        let mut panel = column().w_full().max_w(px(480.)).px_4().gap_2().child(
            div()
                .truncate()
                .font_weight(gpui::FontWeight::MEDIUM)
                .child(title.to_owned()),
        );
        if self.queued() {
            let messages = column()
                .id("waiting-messages")
                .max_h(px(148.))
                .overflow_y_scroll()
                .children(self.queued.iter().map(|message| {
                    let key = message.id();
                    row()
                        .gap_2()
                        .items_center()
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_sm()
                                .child(message.preview().to_owned()),
                        )
                        .child(
                            Button::new(format!("cancel-{key}"))
                                .label("Cancel")
                                .on_click(cx.listener(move |shell, _, w, cx| {
                                    shell.withdraw_offline(id, key, w, cx)
                                })),
                        )
                }));
            panel = panel
                .child(
                    div()
                        .text_sm()
                        .text_color(cx.theme().muted_foreground)
                        .child("Waiting to send"),
                )
                .child(messages);
        }
        if let Some(editor) = self.editor.as_ref() {
            let target = editor.clone();
            let field = composer::editor(editor, cx)
                .on_paste(move |item, w, cx| composer::paste_quote(&target, item, w, cx));
            panel = panel.child(
                desktop_chat::composer_surface(cx)
                    .p(px(12.))
                    .gap_2()
                    .when(self.saved.wake_files().next().is_some(), |form| {
                        form.child(self.uploads(id, editor, cx))
                    })
                    .child(
                        composer::quote_clipboard(editor)
                            .max_h(px(130.))
                            .child(field),
                    )
                    .child(
                        row().justify_end().child(
                            Button::new("wake-send")
                                .label(label)
                                .primary()
                                .disabled(!self.can_send(cx))
                                .on_click(cx.listener(move |shell, _, w, cx| {
                                    shell.queue_offline(id, w, cx)
                                })),
                        ),
                    ),
            );
        } else if !self.queued() {
            panel = panel.child(
                div()
                    .text_sm()
                    .child("Your draft will be available when the chat reopens."),
            );
        }
        panel.when_some(self.error.clone(), |panel, error| {
            panel.child(div().text_sm().text_color(cx.theme().danger).child(error))
        })
    }
}

impl Machines {
    fn active_composer(&mut self, id: Uuid) -> Option<&mut Composer> {
        if let Some(runner) = self.runner.as_mut() {
            runner.active_composer(id)
        } else if let Some(guest) = self.guest.as_mut() {
            guest.active_composer(id)
        } else {
            self.recovery.active_composer(id)
        }
    }
}

impl Shell {
    fn queue_offline(&mut self, id: Uuid, w: &mut Window, cx: &mut Context<Self>) {
        if self.machines.runner.is_some() {
            self.send_to_runner(id, w, cx);
        } else if self.machines.guest.is_some() {
            self.resume_guest(id, true, w, cx);
        } else {
            self.queue_return_message(id, w, cx);
        }
    }

    fn withdraw_offline(&mut self, id: Uuid, key: Uuid, w: &mut Window, cx: &mut Context<Self>) {
        let Some(composer) = self.machines.active_composer(id) else {
            return;
        };
        let Some(index) = composer.queued.iter().position(|item| item.id() == key) else {
            return;
        };
        let drafts = self.profile.read(cx).drafts.clone();
        if !composer.address.withdraw(&drafts, &composer.queued[index]) {
            composer.error =
                Some("The saved message changed. Review it when the chat reopens.".into());
        } else {
            composer.queued.remove(index);
            composer.error = None;
            if composer.editor.is_none() {
                composer.mount(id, &drafts, w, cx);
            }
            composer.focus(w, cx);
        }
        cx.notify();
    }
}
