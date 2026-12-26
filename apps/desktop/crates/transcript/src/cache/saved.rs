use super::{Entry, Kind, SessionCache, Snapshot};
use crate::TranscriptPane;
use gpui::Context;
use std::{
    rc::{Rc, Weak},
    sync::Arc,
};
use tokio::sync::oneshot;

pub trait PreviewStorage {
    fn load(&self, session: &str, kind: Kind) -> Option<oneshot::Receiver<Option<Snapshot>>>;
    fn save(&self, session: &str, kind: Kind, snapshot: Arc<Snapshot>);
    fn forget(&self, session: Option<&str>);
}

impl SessionCache {
    pub(super) fn load_saved(&self, cx: &mut Context<TranscriptPane>) {
        if !self.can_preview() {
            return;
        }
        let Some(entry) = self.current() else {
            return;
        };
        if entry.latest.borrow().is_some() {
            return;
        }
        let Some(request) = entry
            .storage
            .as_ref()
            .and_then(|s| s.load(&entry.session, entry.kind))
        else {
            return;
        };
        let original = Rc::downgrade(&entry);
        cx.spawn(async move |weak, cx| {
            let Ok(Some(snapshot)) = request.await else {
                return;
            };
            let _ = weak.update(cx, |pane, cx| {
                if !pane.ready
                    && pane.rows.is_empty()
                    && let Some(cache) = &mut pane.cache
                    && cache.offer(&original, snapshot)
                {
                    cx.notify();
                }
            });
        })
        .detach();
    }

    fn offer(&mut self, original: &Weak<Entry>, snapshot: Snapshot) -> bool {
        if !self.can_preview() || snapshot.is_empty() || !snapshot.is_valid() {
            return false;
        }
        let Some(entry) = self.current() else {
            return false;
        };
        if !Weak::ptr_eq(&Rc::downgrade(&entry), original) || entry.latest.borrow().is_some() {
            return false;
        }
        self.display = Some(self.reader.preview(Arc::new(snapshot)));
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cache::{
        Connections,
        tests::{client, reopen},
    };
    use serde_json::json;

    fn saved() -> Snapshot {
        serde_json::from_value(json!({
            "cursor": 99, "messages":[{"user":true,"text":"Saved text"}]
        }))
        .unwrap()
    }

    #[test]
    fn a_saved_page_cannot_overwrite_live_history_or_supply_a_live_cursor() {
        let client = client();
        let mut store = Connections::default();
        store.register(client.connection_id());
        let mut cache = reopen(&mut store, &client, "chat");
        let source = cache.entry.clone().unwrap();
        assert!(cache.offer(&source, saved()));
        assert!(cache.current().unwrap().latest.borrow().is_none());
        assert!(!cache.offer(&source, saved()));
        cache.record(Snapshot {
            cursor: 1,
            messages: Box::default(),
        });
        assert!(cache.display().is_none());
        assert!(!cache.offer(&source, saved()));
        assert_eq!(
            cache
                .current()
                .unwrap()
                .latest
                .borrow()
                .as_ref()
                .unwrap()
                .cursor,
            1
        );
    }

    #[test]
    fn late_saved_pages_are_ignored_after_sending_switching_kind_or_signing_out() {
        let client = client();
        let mut store = Connections::default();
        store.register(client.connection_id());
        let mut ordinary = reopen(&mut store, &client, "chat");
        let source = ordinary.entry.clone().unwrap();
        ordinary.follow_latest();
        assert!(!ordinary.offer(&source, saved()));
        let mut pending = reopen(&mut store, &client, "chat");
        let mut bot = store.session(&client, "chat").unwrap();
        bot.restore(&mut store, Kind::Bot);
        assert!(!pending.offer(&source, saved()));
        assert!(!bot.offer(&source, saved()));
        let source = bot.entry.clone().unwrap();
        store.clear_previews();
        assert!(!bot.offer(&source, saved()));
    }

    #[test]
    fn oversized_or_non_display_content_is_never_restored() {
        let mut invalid = saved();
        for text in [
            String::new(),
            String::from("<codevisor-event>secret"),
            "🪶".repeat(2200),
        ] {
            invalid.messages[0].text = text.into_boxed_str();
            assert!(!invalid.is_valid());
        }
        let many = serde_json::from_value::<Snapshot>(json!({
            "cursor": 4, "messages": vec![json!({"user":false, "text":"line"});33]
        }))
        .unwrap();
        assert!(!many.is_valid());
    }
}
