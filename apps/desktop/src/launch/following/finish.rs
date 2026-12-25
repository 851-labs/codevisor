use super::Launcher;
use crate::drafts::{CompletedLaunch, LaunchSource, chat_storage};
use desktop_chat::{ComposerDraft, OpeningBatch};
use desktop_core::{ConnectionId, navigation::Pane};
use gpui::{Context, Window};

impl Launcher {
    pub(in crate::launch) fn sent(
        &mut self,
        pane: Pane,
        goal_files: Option<ComposerDraft>,
        connection: ConnectionId,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let submitted = self.following.as_ref().is_some_and(|next| next.authorized);
        if !submitted || self.draft.next.queued.is_empty() {
            self.complete_launch(pane, goal_files, connection, false, window, cx);
            return;
        }
        let queue = self.draft.next.queued.clone();
        let checkpoint = self.draft.store.checkpoint();
        self.sending = Some(desktop_ui::run_in(
            window,
            cx,
            checkpoint,
            move |this, result, window, cx| {
                if queue != this.draft.next.queued {
                    this.sent(pane, goal_files, connection, window, cx);
                    return;
                }
                this.complete_launch(pane, goal_files, connection, result.is_ok(), window, cx);
            },
        ));
    }

    fn complete_launch(
        &mut self,
        pane: Pane,
        goal_files: Option<ComposerDraft>,
        connection: ConnectionId,
        release: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let transferred = !self.draft.next.is_empty() || goal_files.is_some();
        if transferred
            && !pane.session_id().is_some_and(|session| {
                self.transfer(
                    session,
                    connection,
                    goal_files.unwrap_or_default(),
                    release,
                    cx,
                )
            })
        {
            self.stop_sending();
            self.send_error = Some("The first message was accepted. Your follow-ups are saved here. Reconnect or check the chat for another draft before retrying.".into());
            cx.emit(super::super::LaunchEvent::Failed);
            cx.notify();
            return;
        }
        self.following = None;
        self.draft.next = Default::default();
        self.finish_launch(pane, connection, transferred, window, cx);
    }

    fn transfer(
        &self,
        session: &str,
        connection: ConnectionId,
        goal_files: ComposerDraft,
        release: bool,
        cx: &mut Context<Self>,
    ) -> bool {
        let draft = &self.draft;
        let Some(saved) = draft
            .saved()
            .filter(|stored| stored.identity == draft.identity && stored.next == draft.next)
        else {
            return false;
        };
        let source = match (&draft.slot, draft.target.pane()) {
            (Some(slot), None) => LaunchSource::Pending(&slot.scope, slot.id),
            (None, Some(pane)) => LaunchSource::Side(pane),
            _ => return false,
        };
        let scope = draft
            .identity
            .execution
            .as_ref()
            .map_or(&self.scope, |e| &e.scope);
        let storage = chat_storage(scope);
        let queued = if draft.next.queued.is_empty() {
            None
        } else {
            let (client, machine, instance) = if draft.target.pane().is_some() {
                if self.client.connection_id() != connection || self.client.is_runner() {
                    return false;
                }
                let Some(instance) = self.side_instance.clone() else {
                    return false;
                };
                (self.client.clone(), draft.owner.clone(), instance)
            } else {
                let Some(route) = self.fleet.execution(scope, connection) else {
                    return false;
                };
                let Some(identity) = route.identity() else {
                    return false;
                };
                let machine = if identity.runner {
                    scope.clone()
                } else {
                    identity.server
                };
                (route.client.clone(), machine, identity.instance)
            };
            let Some(batch) = OpeningBatch::new(client, machine, session, &draft.next.queued)
            else {
                return false;
            };
            Some((instance, batch))
        };
        let composer = goal_files.with_prompt(draft.next.text.clone(), draft.next.links.clone());
        let store = draft.store.clone();
        let accepted = store.complete(CompletedLaunch {
            source,
            from: &draft.storage,
            expected: &saved,
            destination: &storage,
            session,
            composer,
            queued: queued
                .as_ref()
                .map(|(id, batch)| (id.as_str(), batch.snapshot())),
        });
        if accepted
            && release
            && let Some((instance, batch)) = queued
        {
            let id = session.to_owned();
            batch.submit(
                move |snapshot| store.save_outbox(&storage, &instance, &id, snapshot),
                cx,
            );
        }
        accepted
    }
}
