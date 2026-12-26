use super::{Following, Launcher};
use desktop_chat::ComposerDraft;
use desktop_core::{Client, ConnectionId, navigation::Pane};
use gpui::{Context, Window};

#[derive(Default)]
pub(super) enum Handoff {
    #[default]
    Editing,
    Applying,
    Paused {
        accepted: Box<Accepted>,
        reason: String,
    },
}

pub(super) struct Accepted {
    pane: Pane,
    files: Option<ComposerDraft>,
    connection: ConnectionId,
}

impl Handoff {
    pub(super) fn editable(&self) -> bool {
        matches!(self, Self::Editing)
    }
}

impl Following {
    pub(in crate::launch) fn cancel_handoff(&mut self) {
        self.handoff = Handoff::Editing;
    }
}

impl Launcher {
    fn settings_route(&self, pane: &Pane, connection: ConnectionId) -> Option<Client> {
        let draft = &self.draft;
        let settings = draft.next.settings.as_ref()?;
        let opening = self.opening_controls().model()?;
        if self.connection() != Some(connection)
            || self.runner_destination()
            || draft.sandbox.is_some()
            || draft.identity.pending_session()? != pane.session_id()?
            || !draft
                .saved()
                .is_some_and(|saved| saved.identity == draft.identity && saved.next == draft.next)
        {
            return None;
        }
        settings.selected(&self.catalog, opening)?;
        let scope = draft
            .identity
            .execution
            .as_ref()
            .map_or(&self.scope, |e| &e.scope);
        let (client, server, _) = self.follow_up_route(scope, connection)?;
        (client.connection_id() == connection
            && client.verified_server_id() == Some(&server)
            && pane
                .resource_server_id
                .as_ref()
                .is_none_or(|id| id == &server))
        .then_some(client)
    }

    pub(super) fn apply_follow_up_settings(
        &mut self,
        pane: Pane,
        files: Option<ComposerDraft>,
        connection: ConnectionId,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(changes) = self.draft.next.settings.clone() else {
            return;
        };
        self.close_picker(cx);
        self.dismiss_commands(cx);
        let accepted = Box::new(Accepted {
            pane,
            files,
            connection,
        });
        let route = self.settings_route(&accepted.pane, connection);
        let Some(next) = self.following.as_mut() else {
            return;
        };
        let Some(client) = route else {
            next.handoff = Handoff::Paused {
                accepted,
                reason: "Check the chat, account and selected model before retrying.".into(),
            };
            cx.notify();
            return;
        };
        next.handoff = Handoff::Applying;
        let message = (!self.draft.goal).then(|| self.draft.identity.message().to_owned());
        let session = accepted.pane.session_id().unwrap_or_default().to_owned();
        let workspace = accepted.pane.workspace_id.clone();
        let checkpoint = self.draft.store.checkpoint();
        let saved = self.draft.next.clone();
        self.sending = Some(desktop_ui::run_in(
            window,
            cx,
            async move {
                checkpoint.await?;
                changes
                    .apply(client, &workspace, &session, message.as_deref())
                    .await
            },
            move |this, result, w, cx| {
                if result.is_ok()
                    && this.draft.next == saved
                    && this.settings_route(&accepted.pane, connection).is_some()
                {
                    this.complete_launch(accepted.pane, accepted.files, connection, true, w, cx);
                } else if let Some(next) = this.following.as_mut() {
                    let reason = result.err().map_or_else(
                        || "The chat or draft changed.".to_owned(),
                        |error| error.to_string(),
                    );
                    next.handoff = Handoff::Paused { accepted, reason };
                }
            },
        ));
        cx.notify();
    }

    pub(super) fn resume_follow_ups(
        &mut self,
        retry: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(next) = self.following.as_mut() else {
            return;
        };
        if !matches!(next.handoff, Handoff::Paused { .. }) {
            return;
        }
        if let Handoff::Paused { accepted, .. } = std::mem::take(&mut next.handoff) {
            if retry {
                self.sent(
                    accepted.pane,
                    accepted.files,
                    accepted.connection,
                    window,
                    cx,
                );
            } else {
                self.complete_launch(
                    accepted.pane,
                    accepted.files,
                    accepted.connection,
                    false,
                    window,
                    cx,
                );
            }
        }
    }
}
