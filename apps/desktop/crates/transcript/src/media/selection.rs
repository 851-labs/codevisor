use super::File;
use crate::{TranscriptPane, model::Turn, pictures::Source, rows::Line};
use desktop_core::{Client, ConnectionId};
use gpui::Window;
use std::sync::{Arc, Weak};

#[derive(Clone)]
pub(super) struct Origin {
    connection: ConnectionId,
    session: String,
    surface: Surface,
    turn: Option<Weak<Turn>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Surface {
    Transcript,
    Composer(u64),
    Preview(u64),
}

impl Surface {
    fn current(pane: &TranscriptPane) -> Self {
        match &pane.media.viewer {
            None => Self::Transcript,
            Some(viewer) if viewer.has_message() => Self::Preview(pane.media.preview_generation),
            Some(_) => Self::Composer(pane.media.preview_generation),
        }
    }
}

pub(super) struct Selection {
    origin: Origin,
    pub row: Option<String>,
    pub file: File,
}

impl Origin {
    pub fn capture(pane: &TranscriptPane, row: Option<&str>) -> Self {
        Self {
            connection: pane.client.connection_id(),
            session: pane.session_id.clone(),
            surface: Surface::current(pane),
            turn: row.and_then(|id| turn(&pane.rows, id)).map(Arc::downgrade),
        }
    }

    pub fn select(&self, row: Option<&str>, file: &File) -> Selection {
        Selection {
            origin: self.clone(),
            row: row.map(str::to_owned),
            file: file.clone(),
        }
    }
}

impl Selection {
    pub fn current(&self, pane: &TranscriptPane, window: &Window) -> bool {
        if !pane.focus.is_rendered(window)
            || pane.has_open_bot_thread()
            || pane.marking_up()
            || !self.belongs_to(
                &pane.client,
                &pane.session_id,
                &pane.rows,
                Surface::current(pane),
            )
        {
            return false;
        }
        match self.row.as_deref() {
            None => pane.previewing(&self.file.source),
            Some("") => matches!(
                self.origin.surface,
                Surface::Transcript | Surface::Composer(_)
            ),
            Some(_) => true,
        }
    }

    fn belongs_to(&self, client: &Client, session: &str, rows: &[Line], surface: Surface) -> bool {
        if self.origin.connection != client.connection_id()
            || self.origin.session != session
            || self.origin.surface != surface
        {
            return false;
        }
        if let Source::Path {
            session: source, ..
        } = &self.file.source
            && source != session
        {
            return false;
        }
        match self.row.as_deref() {
            None | Some("") => true,
            Some(id) => self.origin.turn.as_ref().is_some_and(|expected| {
                turn(rows, id).is_some_and(|turn| expected.ptr_eq(&Arc::downgrade(turn)))
            }),
        }
    }
}

fn turn<'a>(rows: &'a [Line], id: &str) -> Option<&'a Arc<Turn>> {
    rows.iter()
        .find(|line| line.id() == id)?
        .message()
        .map(|row| &row.turn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        api::Item,
        model::History,
        rows::{Disclosure, timeline},
    };

    #[test]
    fn a_menu_follows_the_same_turn_through_a_prepend_but_rejects_reuse_and_reconnection() {
        let guest = Client::new("https://example.invalid", None).unwrap();
        let replacement = Client::new("https://example.invalid", None).unwrap();
        let line = |id: &str, text: &str| {
            let mut history = History::default();
            history.turns.push(Arc::new(Turn::new(Item {
                id: id.into(),
                role: "user".into(),
                text: text.into(),
                ..Item::default()
            })));
            timeline(&history, &Disclosure::default()).remove(0)
        };
        let mut rows = vec![line("one", "first")];
        let row = "one:user";
        let origin = Origin {
            connection: guest.connection_id(),
            session: "session".into(),
            surface: Surface::Transcript,
            turn: Some(Arc::downgrade(turn(&rows, row).unwrap())),
        };
        let select = |session: &str| {
            let file = File::named(
                Source::Path {
                    session: session.into(),
                    path: "photo.png".into(),
                },
                "photo.png".into(),
            );
            origin.select(Some(row), &file)
        };
        let image = select("session");
        rows.insert(0, line("older", "previous"));
        assert!(image.belongs_to(&guest, "session", &rows, Surface::Transcript));
        assert!(!select("another").belongs_to(&guest, "session", &rows, Surface::Transcript));
        assert!(!image.belongs_to(&guest, "another", &rows, Surface::Transcript));
        assert!(!image.belongs_to(&replacement, "session", &rows, Surface::Transcript));
        let old = rows.remove(1);
        assert!(!image.belongs_to(&guest, "session", &rows, Surface::Transcript));
        rows.push(line("one", "changed"));
        assert_eq!(rows[1].id(), old.id());
        assert!(!image.belongs_to(&guest, "session", &rows, Surface::Transcript));
    }

    #[test]
    fn closing_or_reopening_the_same_image_invalidates_a_pending_preview_import() {
        let client = Client::new("https://example.invalid", None).unwrap();
        let origin = Origin {
            connection: client.connection_id(),
            session: "chat".into(),
            surface: Surface::Preview(1),
            turn: None,
        };
        let file = File::named(
            Source::Path {
                session: "chat".into(),
                path: "plot.png".into(),
            },
            "plot.png".into(),
        );
        let image = origin.select(None, &file);
        assert!(image.belongs_to(&client, "chat", &[], Surface::Preview(1)));
        for surface in [
            Surface::Transcript,
            Surface::Composer(1),
            Surface::Preview(2),
        ] {
            assert!(!image.belongs_to(&client, "chat", &[], surface));
        }
    }
}
