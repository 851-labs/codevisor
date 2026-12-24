use super::layout::{Placement, Position};
use crate::{BrowserPane, BrowserPreview, BrowserProfile};
use desktop_core::ConnectionId;
use gpui::{App, Global};
use std::{
    cell::Cell,
    collections::HashMap,
    path::Path,
    rc::{Rc, Weak},
};
use tokio::sync::watch;
use uuid::Uuid;

const PROFILE_SCOPE: &str = "picture-in-picture";

type Chats = HashMap<(ConnectionId, Uuid), Session>;

#[derive(Default)]
struct History(HashMap<BrowserProfile, Chats>);

impl Global for History {}

#[derive(Default)]
pub(crate) struct Session {
    position: Rc<Cell<Position>>,
    dismissed: Rc<watch::Sender<bool>>,
}

pub(crate) struct Dismissal(Weak<watch::Sender<bool>>);

impl Dismissal {
    pub fn set(&self, dismissed: bool) {
        if let Some(sender) = self.0.upgrade() {
            sender.send_if_modified(|current| std::mem::replace(current, dismissed) != dismissed);
        }
    }
}

impl History {
    fn open(
        &mut self,
        profile: BrowserProfile,
        connection: ConnectionId,
        session: Uuid,
    ) -> &Session {
        self.0
            .entry(profile)
            .or_default()
            .entry((connection, session))
            .or_default()
    }

    fn reset(&mut self, profile: &BrowserProfile) {
        if let Some(sessions) = self.0.remove(profile) {
            for session in sessions.into_values() {
                session.position.set(Position::default());
            }
        }
    }
}

impl Session {
    pub fn for_chat(connection: ConnectionId, session: Uuid, cx: &mut App) -> &Self {
        let profile = BrowserProfile::for_machine(PROFILE_SCOPE);
        cx.default_global::<History>()
            .open(profile, connection, session)
    }

    pub fn preview(&self) -> (Placement, Dismissal, watch::Receiver<bool>) {
        (
            Placement::new(self.position.clone()),
            Dismissal(Rc::downgrade(&self.dismissed)),
            self.dismissed.subscribe(),
        )
    }
}

impl BrowserPreview {
    pub fn reset_local(profile: &Path, cx: &mut App) {
        cx.default_global::<History>()
            .reset(&BrowserProfile::new(profile, PROFILE_SCOPE));
    }
}

impl BrowserPane {
    pub fn with_pip_session(mut self, owner: ConnectionId, session_id: &str, cx: &mut App) -> Self {
        if let Ok(session) = Uuid::parse_str(session_id) {
            let chat = Session::for_chat(owner, session, cx);
            self.placement = Placement::new(chat.position.clone());
        }
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pip::{Content, Handle};
    use desktop_core::Client;
    use gpui::{point, px, size};
    use std::time::Duration;

    #[test]
    fn recreated_cards_share_a_corner_but_keep_independent_sizes() {
        let session = Session::default();
        let preview = Content::Preview(1.6);
        let plugin = Content::Plugin(180);
        let open = || {
            let mut placement = Placement::new(session.position.clone());
            placement.area = size(px(1000.), px(800.));
            placement
        };

        let mut live = open();
        live.snap(true, true);
        live.drag(
            preview,
            Handle::Resize(1, 0),
            live.frame(preview),
            point(px(80.), px(0.)),
            Duration::ZERO,
        );
        assert_eq!(open().frame(preview).size.width, px(320.));
        assert!(live.finish_drag(Duration::ZERO));
        let mut app = open();
        let card = app.frame(plugin);
        assert_eq!(card.origin, point(px(0.), px(800.) - card.size.height));
        assert_eq!(card.size.width, px(360.));
        app.drag(
            plugin,
            Handle::Resize(1, 0),
            card,
            point(px(90.), px(0.)),
            Duration::ZERO,
        );
        assert!(app.finish_drag(Duration::ZERO));
        app.snap(false, false);
        assert_eq!(open().frame(preview).origin, point(px(600.), px(0.)));
        assert_eq!(open().frame(Content::Preview(0.625)).size.width, px(250.));
        live.reset_size(preview);
        assert_eq!(open().frame(plugin).size.width, px(450.));
        assert_eq!(open().frame(preview).size.width, px(320.));
        app.reset_size(plugin);
        assert_eq!(open().frame(plugin).size.width, px(360.));
    }

    #[test]
    fn reset_revokes_old_views_and_only_the_same_profile_connection_and_chat_restore() {
        let client = || {
            Client::new("https://example.invalid", None)
                .unwrap()
                .connection_id()
        };
        let connection = client();
        let chat = Uuid::from_u128(1);
        let profile = BrowserProfile::new("profile", PROFILE_SCOPE);
        let other = BrowserProfile::new("other", PROFILE_SCOPE);
        let mut history = History::default();
        let (mut old, dismissal, changes) =
            history.open(profile.clone(), connection, chat).preview();
        old.snap(true, true);
        dismissal.set(true);
        let content = Content::Preview(1.6);
        let area = size(px(800.), px(600.));
        let (mut reopened, _, observed) = history.open(profile.clone(), connection, chat).preview();
        reopened.area = area;
        assert_eq!(reopened.frame(content).origin.x, px(0.));
        assert!(*observed.borrow());
        dismissal.set(false);
        assert!(!*observed.borrow());
        dismissal.set(true);
        for (root, owner, id) in [
            (other.clone(), connection, chat),
            (profile.clone(), client(), chat),
            (profile.clone(), connection, Uuid::from_u128(2)),
        ] {
            let (mut placement, _, dismissed) = history.open(root, owner, id).preview();
            placement.area = area;
            assert_eq!(placement.frame(content).origin, point(px(480.), px(0.)));
            assert!(!*dismissed.borrow());
        }

        let (_, other_dismissal, other_changes) = history.open(other, connection, chat).preview();
        other_dismissal.set(true);
        history.reset(&profile);
        assert!(changes.has_changed().is_err());
        let (mut fresh, _, dismissed) = history.open(profile, connection, chat).preview();
        old.snap(true, true);
        dismissal.set(true);
        fresh.area = area;
        assert_eq!(fresh.frame(content).origin, point(px(480.), px(0.)));
        assert!(!*dismissed.borrow());
        assert!(*other_changes.borrow());
        assert!(other_changes.has_changed().is_ok());
    }
}
