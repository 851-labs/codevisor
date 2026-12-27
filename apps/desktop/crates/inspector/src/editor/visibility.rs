use super::{Location, SharedDocument, Source, buffer::SharedBuffer, shared::Poll};
use gpui::{App, Context, Window};

#[derive(Default)]
pub(super) enum Visibility {
    #[default]
    Untracked,
    Hidden {
        read_at_hide: Option<u64>,
    },
    Visible,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Refresh {
    Now,
    WhenIdle,
}

impl Source {
    pub(crate) fn pane_visibility(&self) -> Option<bool> {
        match self.visibility {
            Visibility::Untracked => None,
            Visibility::Hidden { .. } => Some(false),
            Visibility::Visible => Some(true),
        }
    }

    pub(crate) fn set_visible(&mut self, visible: bool, cx: &mut Context<Self>) {
        if !visible {
            self.retire_line(cx);
        }
        let doc = self.document.read(cx);
        let refresh =
            self.visibility
                .update(visible, &doc.location, &doc.content, doc.current_read());
        if let Some(refresh) = refresh {
            self.document
                .update(cx, |doc, cx| doc.on_reveal(refresh, cx));
        }
    }

    pub(super) fn bind_disk_observers(&self, window: &mut Window, cx: &mut Context<Self>) {
        cx.observe_window_activation(window, |this, window, cx| {
            if this.observes_disk(Poll::Rendered, window, cx) {
                this.document
                    .update(cx, |doc, cx| doc.activation(window.is_window_active(), cx));
            }
        })
        .detach();
        cx.subscribe_in(
            &self.document,
            window,
            |this, doc, poll: &Poll, window, cx| {
                if window.is_window_active() && this.observes_disk(*poll, window, cx) {
                    doc.update(cx, SharedDocument::refresh);
                }
            },
        )
        .detach();
    }

    fn observes_disk(&self, poll: Poll, window: &Window, cx: &App) -> bool {
        !self.location.saved()
            && self
                .visibility
                .accepts(poll, self.focus.is_rendered(window))
            && self.current_page(cx)
    }
}

impl Visibility {
    fn accepts(&self, poll: Poll, rendered: bool) -> bool {
        match self {
            Self::Untracked => rendered,
            Self::Hidden { .. } => false,
            Self::Visible => rendered || matches!(poll, Poll::Reveal),
        }
    }

    fn update(
        &mut self,
        visible: bool,
        location: &Location,
        content: &SharedBuffer,
        current_read: Option<u64>,
    ) -> Option<Refresh> {
        if !visible {
            if !matches!(self, Self::Hidden { .. }) {
                *self = Self::Hidden {
                    read_at_hide: current_read,
                };
            }
            return None;
        }

        let Self::Hidden { read_at_hide } = std::mem::replace(self, Self::Visible) else {
            return None;
        };
        if location.saved() || !content.has_text() {
            return None;
        }

        if content.buffer.saving {
            return Some(Refresh::WhenIdle);
        }
        match current_read {
            None => Some(Refresh::Now),
            Some(_) if current_read == read_at_hide && content.seen => Some(Refresh::WhenIdle),
            Some(_) => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Location, Poll, Refresh, SharedBuffer, Visibility};
    use crate::{
        document::{Issue, Snapshot},
        drafts::Draft,
    };

    fn snapshot(text: Option<&str>, writable: bool) -> Snapshot {
        Snapshot {
            path: "/work/note.md".into(),
            version: "v1".into(),
            content: text.map(str::to_owned),
            size: text.map_or(0, |value| value.len() as u64),
            reason: None,
            writable,
        }
    }

    fn opened(text: Option<&str>, writable: bool) -> SharedBuffer {
        let mut file = SharedBuffer::default();
        file.receive(None, Ok(Some(snapshot(text, writable))), false);
        file
    }

    #[test]
    fn only_returning_to_a_hidden_pane_refreshes_its_open_text() {
        let path = Location::new("/work", "note.md");
        let file = opened(Some("original"), true);
        let mut pane = Visibility::default();
        assert!(pane.accepts(Poll::Rendered, true));
        assert!(!pane.accepts(Poll::Reveal, false));
        let requests = [true, true, false, false, true, true, false, true]
            .map(|visible| pane.update(visible, &path, &file, None));
        let refresh = Some(Refresh::Now);
        assert_eq!(
            requests,
            [None, None, None, None, refresh, None, None, refresh]
        );
        assert!(pane.accepts(Poll::Rendered, true));
    }

    #[test]
    fn returning_during_initial_load_does_not_schedule_a_second_read() {
        let path = Location::new("/work", "note.md");
        let mut recovered = SharedBuffer::default();
        recovered.restore(Draft {
            text: "local".into(),
            base: snapshot(Some("original"), true).into(),
        });
        for file in [SharedBuffer::default(), recovered] {
            let mut pane = Visibility::default();
            pane.update(false, &path, &file, Some(1));
            assert_eq!(pane.update(true, &path, &file, Some(1)), None);
        }
    }

    #[test]
    fn only_a_read_started_before_hiding_needs_a_follow_up() {
        let path = Location::new("/work", "note.md");
        let file = opened(Some("original"), true);
        let mut pane = Visibility::default();
        pane.update(false, &path, &file, Some(2));
        assert_eq!(
            pane.update(true, &path, &file, Some(2)),
            Some(Refresh::WhenIdle)
        );
        assert_eq!(pane.update(true, &path, &file, Some(2)), None);

        pane.update(false, &path, &file, Some(3));
        pane.update(false, &path, &file, Some(4));
        assert_eq!(pane.update(true, &path, &file, Some(4)), None);
    }

    #[test]
    fn a_reveal_during_a_save_rechecks_the_conflict_only_while_visible() {
        let path = Location::new("/work", "note.md");
        let mut file = opened(Some("original"), true);
        let mut pane = Visibility::default();
        file.edit("draft".into(), &[]);
        pane.update(false, &path, &file, None);
        assert!(!pane.accepts(Poll::Rendered, true));
        file.buffer.begin(&file.text, false).unwrap();
        assert_eq!(
            pane.update(true, &path, &file, None),
            Some(Refresh::WhenIdle)
        );
        assert_eq!(pane.update(true, &path, &file, None), None);

        let mut changed = snapshot(Some("remote"), true);
        changed.version = "v2".into();
        file.finish(Err(Issue::Conflict(changed)));
        assert!(!pane.accepts(Poll::Rendered, false));
        assert!(pane.accepts(Poll::Reveal, false));

        pane.update(false, &path, &file, None);
        assert!(!pane.accepts(Poll::Reveal, true));
        assert_eq!(pane.update(true, &path, &file, None), Some(Refresh::Now));
        assert_eq!(file.text, "draft");
        assert!(!file.buffer.can_autosave());
    }

    #[test]
    fn read_only_machine_text_refreshes_but_saved_copies_and_binary_files_do_not() {
        let machine = Location::new("/work", "note.md");
        let saved = Location::new("", "https://attachments.codevisor.invalid/id?name=note.md");
        let reveal = |path: &Location, file: &SharedBuffer| {
            let mut pane = Visibility::default();
            pane.update(false, path, file, None);
            pane.update(true, path, file, None)
        };
        let text = opened(Some(""), false);
        assert_eq!(reveal(&machine, &text), Some(Refresh::Now));
        assert_eq!(reveal(&saved, &text), None);
        assert_eq!(reveal(&machine, &opened(None, false)), None);
    }
}
