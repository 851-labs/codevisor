mod checkout;
mod copying;
pub(super) use checkout::Checkout;

use super::{
    ActiveDraft, Chat, Identity, LaunchEvent, Launcher, ModelSelection, Promotion,
    start::{Prepared, Start},
    updates::Hold,
};
use desktop_chat::{composer, model_picker::PickerKind};
use desktop_core::navigation::Pane;
use desktop_machines::CloudSession;
use desktop_ui::run_in;
use gpui::{Context, Window};

impl ModelSelection {
    pub(in crate::launch) fn opening_chat(&self, draft: &ActiveDraft, text: String) -> Chat {
        let (harness, settings) = if let Some(saved) = draft.identity.runner_config() {
            ("codex".to_owned(), saved.clone())
        } else if let Some(model) = self.model() {
            (model.harness.clone(), model.selections(&draft.parameters))
        } else if let Self::Prepared { harness, .. } = self {
            (harness.clone(), draft.parameters.clone())
        } else {
            (
                draft.harness().unwrap_or_default().to_owned(),
                Default::default(),
            )
        };
        Chat {
            ids: draft.identity.clone(),
            harness,
            settings,
            text,
        }
    }
}

impl Launcher {
    pub(super) fn unsupported_goal(&self) -> bool {
        self.draft.goal
            && !self.draft.identity.created()
            && self
                .selection
                .config()
                .is_some_and(|config| !config.supports_goals())
    }

    pub(super) fn checkout_blocker(&self) -> Option<&'static str> {
        let missing = self.draft.target.missing()?;
        if !missing.can_setup() {
            return Some(
                "This folder is only available on its original machine. Choose a project or No Project.",
            );
        }
        let source = missing.source.as_ref()?;
        self.fleet
            .route(source.server_id())
            .is_none_or(|route| !source.connected(&route.machine, &route.client))
            .then_some("Reconnect the original machine or choose another project to continue.")
    }

    pub(super) fn can_submit(&self, cx: &Context<Self>) -> bool {
        let editor = self.editor.read(cx);
        if self.readonly()
            || !self.routed()
            || self.fleet.waiting_for_connection()
            || self.checkout_blocker().is_some()
            || self.menu.is_some()
            || editor.is_composing()
            || self.loading_commands()
        {
            return false;
        }
        if self.show_commands() {
            return true;
        }
        let preparing = self.opening_file_count();
        if (self.attachments.pending() && preparing.is_none())
            || self.draft.missing_files(preparing)
            || self.follow_up_too_large()
            || self.runner_blocker().is_some()
            || self.unsupported_goal()
            || (self.draft.goal && self.updating().is_some())
            || self.sandbox_unavailable().is_some()
            || matches!(
                self.promotion,
                Promotion::Running { .. } | Promotion::Failed(_)
            )
        {
            return false;
        }
        let has_text = editor.text().chars().any(|c| !c.is_whitespace());
        if !has_text && (self.draft.goal || (self.draft.files.is_empty() && preparing.is_none())) {
            return false;
        }
        if self.draft.identity.configuration_bound() {
            return true;
        }
        self.models_ready() && !self.selection.pending()
    }

    pub(super) fn submit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.readonly() || self.editor.read(cx).is_composing() || self.menu.is_some() {
            return;
        }
        if self.accept_command(window, cx) || !self.can_submit(cx) {
            return;
        }
        let default_model = if self.draft.identity.configuration_bound() || self.selection.ready() {
            None
        } else {
            let Some(default) = self.selection.default_for_send(
                &self.catalog,
                &self.draft,
                self.runner_destination(),
            ) else {
                self.show_picker(PickerKind::Models, window, cx);
                return;
            };
            Some(default)
        };
        if !self.promotion.ready() {
            return;
        }
        self.draft.expected_files = self.opening_file_count();
        if !self.begin_send(cx) {
            self.draft.expected_files = None;
            return;
        }
        self.begin_following(default_model, window, cx);
        if self.draft.expected_files.is_some() {
            self.wait_for_copies(window, cx);
            return;
        }
        self.open_chat(window, cx);
    }

    fn open_chat(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let text = composer::prompt(self.editor.read(cx)).trim().to_owned();
        let request = Start {
            worktree_attempt: self.draft.identity.worktree_attempt(),
            guest: None,
            client: self.client.clone(),
            files: self.draft.files.clone(),
            attachment_directory: self.draft.store.attachments.clone(),
            machine: self.draft.machine.clone(),
            target: self.draft.target.clone(),
            goal: self.draft.goal,
            mode: self.draft.mode.clone(),
            model_field: self.selection.model().and_then(|model| model.field.clone()),
            chat: self.selection.opening_chat(&self.draft, text),
        };
        self.resolving = None;
        self.worktree = None;
        self.send_error = None;
        self.error = None;
        if let Some(missing) = self.draft.target.missing() {
            self.setup_checkout(missing.clone(), request, window, cx);
            return;
        }
        self.start_chat(request, window, cx);
    }

    fn start_chat(&mut self, request: Start, window: &mut Window, cx: &mut Context<Self>) {
        if self.draft.sandbox.is_some() {
            self.review_sandbox(request, window, cx);
        } else {
            self.send_on(request, window, cx);
        }
    }

    pub(super) fn send_on(
        &mut self,
        mut request: Start,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.draft.slot.is_some() {
            let Some(route) = self
                .fleet
                .route(&request.machine)
                .filter(|route| route.client.connection_id() == request.client.connection_id())
            else {
                self.failed(
                    anyhow::anyhow!("The machine disconnected before setup. Reconnect to retry."),
                    window,
                    cx,
                );
                return;
            };
            let destination = super::pending::Execution::new(route, &request);
            if !request.chat.ids.bind_execution(destination) {
                self.failed(anyhow::anyhow!("The destination changed. Reconnect to the original machine and project to retry."), window, cx);
                return;
            }
        }
        if !request.client.is_runner() {
            self.prepare_send(request, None, window, cx);
            return;
        }
        if self.draft.next.settings.is_some() || self.draft.next.goal {
            self.failed(
                anyhow::anyhow!(
                    "This sandbox can’t change follow-up settings. Clear them before sending."
                ),
                window,
                cx,
            );
            return;
        }
        if self.draft.next.staged_files().next().is_some() {
            self.failed(
                anyhow::anyhow!(
                    "This sandbox accepts text only. Remove the follow-up attachments to send."
                ),
                window,
                cx,
            );
            return;
        }
        let Some(cloud) = self.fleet.cloud.clone().filter(|_| {
            self.fleet
                .route(&request.machine)
                .is_some_and(|route| route.client.connection_id() == request.client.connection_id())
        }) else {
            self.failed(
                anyhow::anyhow!("Reconnect to the sandbox to send this chat."),
                window,
                cx,
            );
            return;
        };
        self.sending = Some(run_in(
            window,
            cx,
            async move {
                let staged = request.stage_runner(&cloud).await?;
                Ok((staged, cloud))
            },
            |this, result, window, cx| match result {
                Ok((staged, cloud))
                    if this
                        .fleet
                        .cloud
                        .as_ref()
                        .is_some_and(|current| current.same_session(&cloud)) =>
                {
                    this.prepare_send(staged, Some(cloud), window, cx);
                }
                Ok(_) => this.failed(
                    anyhow::anyhow!("The Cloud account changed. Reopen this sandbox."),
                    window,
                    cx,
                ),
                Err(error) => this.failed(error, window, cx),
            },
        ));
        cx.notify();
    }

    fn prepare_send(
        &mut self,
        request: Start,
        cloud: Option<CloudSession>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let client = request.client.clone();
        let machine = request.machine.clone();
        let route = self.fleet.route(&machine).cloned();
        if self.draft.target.pane().is_none()
            && route
                .as_ref()
                .is_none_or(|r| r.client.connection_id() != client.connection_id())
        {
            self.failed(
                anyhow::anyhow!("This machine disconnected before the chat could start."),
                window,
                cx,
            );
            return;
        }
        if request.chat.ids != self.draft.identity {
            self.draft.identity = request.chat.ids.clone();
            self.save_draft(cx);
        }
        if let Some(hold) =
            Hold::for_send(&client, &machine, &request.chat.ids, &request.chat.harness)
        {
            self.wait_for_update(hold, window, cx, move |this, window, cx| {
                this.prepare_send(request, cloud, window, cx);
            });
            return;
        }
        let progress = request.new_worktree().then(|| {
            let (view, progress) = desktop_transcript::LiveWorktree::observe(cx);
            cx.subscribe(
                &view,
                |this, view, _: &desktop_transcript::WorktreeChanged, cx| {
                    if this.worktree.as_ref() == Some(&view) {
                        cx.notify();
                    }
                },
            )
            .detach();
            self.worktree = Some(view);
            progress
        });
        let checkpoint = self.draft.store.checkpoint();
        self.sending = Some(run_in(
            window,
            cx,
            async move {
                checkpoint.await?;
                if let Some(route) = route {
                    route.verify().await?;
                }
                request.prepare(cloud, progress).await
            },
            move |this, result, window, cx| match result {
                Ok(prepared) => this.deliver(prepared, client, machine, window, cx),
                Err(error) => this.failed(error, window, cx),
            },
        ));
        cx.notify();
    }

    fn deliver(
        &mut self,
        prepared: Prepared,
        client: desktop_core::Client,
        machine: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.draft.identity != prepared.ids {
            self.draft.identity = prepared.ids.clone();
            self.save_draft(cx);
        }
        let connection = client.connection_id();
        if self.draft.target.pane().is_none()
            && self
                .fleet
                .route(&machine)
                .is_none_or(|route| route.client.connection_id() != connection)
        {
            self.stop_sending();
            self.send_error =
                Some("The machine disconnected. Reconnect to deliver this draft.".into());
            cx.notify();
            return;
        }
        if matches!(
            prepared.delivery.destination,
            super::delivery::Destination::Server
        ) && let Some(hold) = Hold::for_send(&client, &machine, &prepared.ids, &prepared.harness)
        {
            self.wait_for_update(hold, window, cx, move |this, window, cx| {
                this.deliver(prepared, client, machine, window, cx);
            });
            return;
        }
        let checkpoint = self.draft.store.checkpoint();
        let side = match &self.draft.target {
            super::Target::Pane(tab)
                if matches!(
                    prepared.delivery.destination,
                    super::delivery::Destination::Server
                ) =>
            {
                Some((tab.clone(), self.draft.identity.clone(), machine.clone()))
            }
            _ => None,
        };
        let route = self.fleet.route(&machine).cloned();
        self.sending = Some(run_in(
            window,
            cx,
            async move {
                checkpoint.await?;
                if let Some(route) = route {
                    route.verify().await?;
                }
                let mut delivery = prepared.delivery;
                if let Some((tab, ids, server)) = side {
                    delivery
                        .check_side_chat(&tab, &client, &server, &ids)
                        .await?;
                }
                delivery.send(client).await
            },
            move |this, result, window, cx| match result {
                Ok(follow_up) => this.sent(prepared.pane, follow_up, connection, window, cx),
                Err(error) => this.failed(error, window, cx),
            },
        ));
    }

    fn failed(&mut self, error: anyhow::Error, window: &mut Window, cx: &mut Context<Self>) {
        self.stop_sending();
        if error.is::<super::promotion::Started>() && self.open_existing(cx) {
            return;
        }
        if error.is::<desktop_projects::WorktreeSetupFailure>()
            && self.draft.identity.retry_failed_worktree()
        {
            self.save_draft(cx);
        }
        self.send_error = Some(error.to_string());
        self.refresh_commands(cx);
        self.dismiss_commands(cx);
        if self.draft.slot.is_some() || self.draft.target.pane().is_some() {
            self.last_check = None;
            cx.emit(LaunchEvent::Failed);
        } else {
            self.focus(window, cx);
        }
    }

    pub(super) fn finish_launch(
        &mut self,
        pane: Pane,
        connection: desktop_core::ConnectionId,
        transferred: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.stop_sending();
        self.editor
            .update(cx, |input, cx| input.set_value("", window, cx));
        self.attachments.release(cx);
        self.attachments = Default::default();
        self.clear_sandbox(cx);
        self.draft.identity = Identity::default();
        self.worktree = None;
        self.draft.goal = false;
        let files = std::mem::take(&mut self.draft.files);
        if self.draft.slot.is_some() {
            if !transferred {
                self.draft.finish();
            }
        } else if let Some(id) = self.draft.target.pane() {
            if !transferred {
                self.draft
                    .store
                    .save_launcher(&self.draft.storage, Some(id), None);
            }
            self.lock_pane(cx);
        } else {
            self.save_draft(cx);
            if self.draft.target.pending() {
                self.reload(cx);
            }
        }
        super::discard_staged(&self.draft.store, files);
        cx.emit(LaunchEvent::Sent(Box::new(pane), connection));
    }
}
