use super::{Desk, Launches};
use crate::launch::LaunchDraft;
use desktop_core::ConnectionId;
use gpui::{App, Context, PromptButton, PromptLevel, Window};
use uuid::Uuid;

impl Launches {
    fn idle(&self, id: Uuid, cx: &App) -> bool {
        self.find(id).is_some_and(|entry| {
            !entry.data.busy
                && entry.view.as_ref().is_none_or(|view| {
                    view.read(cx)
                        .pending_snapshot(cx)
                        .is_some_and(|fresh| !fresh.busy)
                })
        })
    }
}

impl Desk {
    fn discardable(&self, id: Uuid, cx: &App) -> Option<LaunchDraft> {
        if !self.launches.idle(id, cx) {
            return None;
        }
        self.profile.read(cx).drafts.pending_launch(
            &self.owner.chat_storage(),
            &self.owner.pending_scope(),
            id,
        )
    }

    pub(in crate::desk) fn discard_pending(
        &mut self,
        owner: ConnectionId,
        id: Uuid,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if w.has_active_prompt() {
            return;
        }
        let Some(saved) = self
            .sidebar_desk(owner, cx)
            .and_then(|desk| desk.discardable(id, cx))
        else {
            return;
        };
        let answer = w.prompt(PromptLevel::Warning, "Discard this draft?",
            Some("This removes the unsent message and its attachments from this device. A previous attempt may have reached the server. Existing chats, workspaces and sandboxes will stay in place."),
            &[PromptButton::cancel("Cancel"), PromptButton::new("Discard Draft")], cx);
        cx.spawn_in(w, async move |view, cx| {
            if matches!(answer.await, Ok(1)) {
                let _ = cx.update(|w, cx| {
                    let _ = view.update(cx, |desk, cx| {
                        if !desk.visible || desk.sidebar_desk(owner, cx).is_none() {
                            return;
                        }
                        if owner == desk.client.connection_id() {
                            desk.remove_pending(id, &saved, w, cx);
                        } else if let Some(peer) = desk.peer(owner) {
                            peer.update(cx, |peer, cx| peer.remove_pending(id, &saved, w, cx));
                        }
                    });
                });
            }
        })
        .detach();
    }

    fn remove_pending(
        &mut self,
        id: Uuid,
        expected: &LaunchDraft,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.discardable(id, cx).as_ref() != Some(expected) {
            return;
        }
        let store = self.profile.read(cx).drafts.clone();
        if !store.save_pending(
            &self.owner.chat_storage(),
            &self.owner.pending_scope(),
            id,
            None,
        ) {
            return;
        }
        crate::launch::discard_staged(&store, expected.staged_files().cloned().collect());
        self.launches.entries.retain(|entry| entry.id != id);
        if self.selected_launch() == Some(id) {
            self.navigate(None, w, cx);
        }
        self.launches_changed(cx);
    }
}
