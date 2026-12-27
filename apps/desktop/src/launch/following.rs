mod finish;
mod handoff;
mod settings;
#[cfg(test)]
mod tests;
mod view;

use super::files::StagedFile;
use super::{Launcher, Promotion};
use desktop_chat::{
    OpeningMessage,
    composer::{FollowUpSettings, QuoteLinks},
    validate_runner_message,
};
use gpui::{App, Context, Entity, Focusable, Window};
use gpui_component::input::{InputEvent, TextareaState};
use serde::{Deserialize, Serialize};

#[derive(Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct FollowUps {
    text: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(super) files: Vec<StagedFile>,
    #[serde(skip_serializing_if = "QuoteLinks::is_implicit")]
    links: QuoteLinks,
    queued: Vec<OpeningMessage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) settings: Option<Box<FollowUpSettings>>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(super) goal: bool,
}

impl FollowUps {
    pub(super) fn staged_files(&self) -> impl Iterator<Item = &StagedFile> {
        self.queued
            .iter()
            .flat_map(|message| message.files.iter())
            .chain(self.files.iter())
    }

    pub(super) fn reset_destination(&mut self) {
        self.settings = None;
        if !self.queued.is_empty() {
            (self.text, self.links) = self.recover("", &QuoteLinks::default());
            self.files = self.staged_files().cloned().collect();
            self.queued.clear();
        }
    }

    pub(super) fn is_empty(&self) -> bool {
        self.text.is_empty()
            && self.queued.is_empty()
            && self.files.is_empty()
            && !self.goal
            && self.settings.is_none()
    }

    fn parts(&self) -> impl Iterator<Item = (&str, &QuoteLinks)> {
        self.queued
            .iter()
            .map(|message| (message.text.as_str(), &message.links))
    }

    pub(super) fn recover(&self, opening: &str, links: &QuoteLinks) -> (String, QuoteLinks) {
        if self.is_empty() {
            return (opening.to_owned(), links.clone());
        }
        QuoteLinks::join(
            std::iter::once((opening, links))
                .chain(self.parts())
                .chain(std::iter::once((self.text.as_str(), &self.links))),
        )
    }

    fn queue(&mut self, runner: bool) -> bool {
        if self.goal
            || self.text.trim().is_empty() && self.files.is_empty()
            || self.files.len() > desktop_chat::composer::MAX_FILES
            || runner && validate_runner_message(&self.text, !self.files.is_empty()).is_err()
        {
            return false;
        }
        let mut entry = OpeningMessage::new(
            std::mem::take(&mut self.text),
            std::mem::take(&mut self.links),
        );
        entry.files = std::mem::take(&mut self.files);
        self.queued.push(entry);
        true
    }
}

#[derive(Default)]
struct History(Option<usize>);

impl History {
    fn step<'a>(
        &mut self,
        entries: impl Iterator<Item = (&'a str, &'a QuoteLinks)>,
        current: &str,
        older: bool,
    ) -> Option<(String, QuoteLinks)> {
        let mut history: Vec<_> = entries
            .filter(|(text, _)| !text.trim().is_empty())
            .collect();
        history.dedup_by(|a, b| a.0 == b.0);
        let index = match self.0 {
            Some(i) if history.get(i).is_some_and(|(text, _)| *text == current) => i,
            _ if current.is_empty() => history.len(),
            _ => {
                self.0 = None;
                return None;
            }
        };
        let next = if older {
            index.checked_sub(1)?
        } else if index < history.len() {
            index + 1
        } else {
            return None;
        };
        self.0 = (next < history.len()).then_some(next);
        Some(
            history
                .get(next)
                .map(|(text, links)| ((*text).to_owned(), (*links).clone()))
                .unwrap_or_default(),
        )
    }
}

pub(super) struct Following {
    pub(super) transcript_scroll: gpui::ScrollHandle,
    queue_scroll: gpui::ScrollHandle,
    pub(super) editor: Entity<TextareaState>,
    history: History,
    pub(super) authorized: bool,
    default_model: Option<Box<super::ModelSelection>>,
    selection: super::ModelSelection,
    handoff: handoff::Handoff,
}

impl Launcher {
    pub(super) fn prepare_following(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.following.is_some() {
            return;
        }
        let editor = desktop_chat::composer::new_editor(window, cx);
        let next = &self.draft.next;
        if !next.text.is_empty() {
            editor.update(cx, |input, cx| {
                input.set_value(next.links.restore(next.text.clone()), window, cx);
                let end = input.text().len();
                input.set_selected_range(end..end, cx);
            });
        }
        cx.subscribe_in(
            &editor,
            window,
            |this, editor, event: &InputEvent, window, cx| {
                if !this
                    .following
                    .as_ref()
                    .is_some_and(|next| &next.editor == editor)
                    || matches!(this.promotion, Promotion::Locked)
                {
                    return;
                }
                match event {
                    InputEvent::Change => {
                        this.save_follow_up(cx);
                        this.sync_commands(cx);
                        cx.notify();
                    }
                    InputEvent::PressEnter { shift: false, .. } => this.queue_follow_up(window, cx),
                    _ => {}
                }
            },
        )
        .detach();
        cx.observe(&editor, |this, editor, cx| {
            if this.following_active()
                && this
                    .following
                    .as_ref()
                    .is_some_and(|next| next.editor == editor)
            {
                this.sync_commands(cx);
            }
        })
        .detach();
        self.following = Some(Following {
            transcript_scroll: Default::default(),
            queue_scroll: Default::default(),
            editor,
            history: History::default(),
            authorized: false,
            default_model: None,
            selection: Default::default(),
            handoff: Default::default(),
        });
    }

    pub(super) fn save_follow_up(&mut self, cx: &Context<Self>) {
        if let Some(next) = &self.following {
            let pending = &mut self.draft.next;
            (pending.text, pending.links) = QuoteLinks::capture(next.editor.read(cx));
            self.save_draft(cx);
        }
    }

    pub(super) fn opening_controls(&self) -> &super::ModelSelection {
        self.following
            .as_ref()
            .and_then(|next| next.default_model.as_deref())
            .unwrap_or(&self.selection)
    }

    pub(super) fn begin_following(
        &mut self,
        default_model: Option<super::ModelSelection>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.prepare_following(window, cx);
        if let Some(next) = &mut self.following {
            next.default_model = default_model.map(Box::new);
            next.authorized = true;
            next.transcript_scroll.scroll_to_bottom();
            next.history = History::default();
            let draft = &self.draft.next;
            next.editor.update(cx, |input, cx| {
                if QuoteLinks::capture(input).0 != draft.text {
                    input.set_value(draft.links.restore(draft.text.clone()), window, cx);
                    let pos = input.text().len();
                    input.set_selected_range(pos..pos, cx);
                }
                input.focus(window, cx);
            });
        }
        let launcher = cx.weak_entity();
        cx.defer(move |cx| {
            let _ = launcher.update(cx, |this, cx| {
                if this.following_active() {
                    this.restore_next_selection(cx);
                    this.sync_commands(cx);
                }
            });
        });
    }

    pub(super) fn following_active(&self) -> bool {
        self.following.as_ref().is_some_and(|next| next.authorized)
            && (self.sending() || self.sandbox.busy())
            && self.git_prompt().is_none()
            && !matches!(self.promotion, Promotion::Locked)
    }

    pub(super) fn writing_follow_up(&self) -> bool {
        self.following_active()
            && self.attachments.preview.is_none()
            && self
                .following
                .as_ref()
                .is_some_and(|next| next.handoff.editable())
    }

    fn can_queue(&self, cx: &App) -> bool {
        let Some(next) = &self.following else {
            return false;
        };
        let editor = next.editor.read(cx);
        self.writing_follow_up()
            && !self.draft.next.goal
            && !editor.is_composing()
            && !self.attachments.follow_up_pending()
            && !self.follow_up_too_large()
            && (!self.draft.next.text.trim().is_empty() || !self.draft.next.files.is_empty())
            && (self.draft.next.files.is_empty() || self.supports_files())
            && (!self.runner_destination()
                || validate_runner_message(&self.draft.next.text, false).is_ok())
    }

    fn queue_follow_up(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.writing_follow_up()
            || self.menu.is_some()
            || self
                .following
                .as_ref()
                .is_none_or(|next| next.editor.read(cx).is_composing())
            || self.accept_command(window, cx)
            || !self.can_queue(cx)
        {
            return;
        }
        let runner = self.runner_destination();
        let Some(next) = self.following.as_mut() else {
            return;
        };
        (self.draft.next.text, self.draft.next.links) = QuoteLinks::capture(next.editor.read(cx));
        if !self.draft.next.queue(runner) {
            return;
        }
        next.queue_scroll.scroll_to_bottom();
        if let Some(message) = self.draft.next.queued.last() {
            for file in &message.files {
                self.attachments.forget_preview(file, cx);
            }
        }
        next.history = History::default();
        next.editor.update(cx, |input, cx| {
            input.set_value("", window, cx);
            input.focus(window, cx);
        });
        self.save_draft(cx);
        cx.notify();
    }

    pub(super) fn recall(&mut self, older: bool, window: &mut Window, cx: &mut Context<Self>) {
        if !self.writing_follow_up()
            || !self.draft.next.files.is_empty()
            || self.attachments.follow_up_pending()
        {
            return;
        }
        let Some(next) = &mut self.following else {
            return;
        };
        let input = next.editor.read(cx);
        if !next.editor.focus_handle(cx).is_focused(window)
            || input.is_composing()
            || !input.selected_range().is_empty()
        {
            return;
        }
        let display = input.display_map();
        let row = display.offset_to_display_row(input.cursor(), false);
        if (older && row != 0) || (!older && row + 1 < display.display_row_count()) {
            return;
        }
        let (text, links) = QuoteLinks::capture(self.editor.read(cx));
        let current = QuoteLinks::capture(input).0;
        let entries = std::iter::once((text.as_str(), &links)).chain(self.draft.next.parts());
        if let Some((value, links)) = next.history.step(entries, &current, older) {
            self.draft.next.text = value.clone();
            self.draft.next.links = links.clone();
            next.editor.update(cx, |input, cx| {
                input.set_value(links.restore(value), window, cx);
                let pos = if older { 0 } else { input.text().len() };
                input.set_selected_range(pos..pos, cx);
            });
            self.save_draft(cx);
            cx.notify();
            cx.stop_propagation();
        }
    }
}
