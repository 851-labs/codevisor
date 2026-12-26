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
        if let Some(ready) = self.attachments.ready_for_chat() {
            self.sending = Some(desktop_ui::run_in(
                window,
                cx,
                async move {
                    ready.await?;
                    Ok(())
                },
                move |this, result, window, cx| {
                    if result.is_ok() {
                        this.sent(pane, goal_files, connection, window, cx);
                    }
                },
            ));
            return;
        }
        let submitted = self.following.as_ref().is_some_and(|next| next.authorized);
        if submitted && self.draft.next.settings.is_some() {
            self.apply_follow_up_settings(pane, goal_files, connection, window, cx);
            return;
        }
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
                if queue != this.draft.next.queued
                    || this.attachments.pending()
                    || this.draft.next.settings.is_some()
                {
                    this.sent(pane, goal_files, connection, window, cx);
                    return;
                }
                this.complete_launch(pane, goal_files, connection, result.is_ok(), window, cx);
            },
        ));
    }

    pub(super) fn complete_launch(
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

    pub(super) fn follow_up_route(
        &self,
        scope: &str,
        connection: ConnectionId,
    ) -> Option<(desktop_core::Client, String, String)> {
        if self.draft.target.pane().is_some() {
            if self.client.connection_id() != connection || self.client.is_runner() {
                return None;
            }
            return Some((
                self.client.clone(),
                self.draft.owner.clone(),
                self.side_instance.clone()?,
            ));
        }
        let route = self.fleet.execution(scope, connection)?;
        let identity = route.identity()?;
        let machine = if identity.runner {
            scope.to_owned()
        } else {
            identity.server
        };
        Some((route.client.clone(), machine, identity.instance))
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
        let mut composer =
            goal_files.with_prompt(draft.next.text.clone(), draft.next.links.clone());
        if draft.next.goal {
            composer = composer.arm_goal();
        }
        let mut queued = None;
        if !draft.next.queued.is_empty() || !draft.next.files.is_empty() {
            let Some((client, machine, instance)) = self.follow_up_route(scope, connection) else {
                return false;
            };
            let mut files = None;
            if draft.next.staged_files().next().is_some() {
                let Some(installation) =
                    crate::profile::sidebar::Owner::launch_installation(scope, &machine, &instance)
                else {
                    return false;
                };
                let attachment_scope = crate::drafts::attachment_scope(&installation, session);
                let store = draft.store.attachment_store(attachment_scope);
                let Some(with_files) = composer.with_staged_files(&draft.next.files, &store) else {
                    return false;
                };
                composer = with_files;
                files = Some(store);
            }
            if !draft.next.queued.is_empty() {
                let Some(batch) =
                    OpeningBatch::new(client, machine, session, &draft.next.queued, files)
                else {
                    return false;
                };
                queued = Some((instance, batch));
            }
        }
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
