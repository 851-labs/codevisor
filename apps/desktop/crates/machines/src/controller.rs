use crate::{
    MachineEvent, MachineRequest, MachinesPane, Page,
    enrollment::{Installing, enrollment_failure},
    fields::Values,
    operation::{Done, Operation, failure},
    sandbox::Lifecycle,
    sandbox_api::Source,
    setup::{Next, Progress},
};
use gpui::{Context, Task};

pub(crate) struct Confirmation {
    pub title: String,
    pub message: String,
    pub accept: &'static str,
    pub destructive: bool,
    operation: Operation,
}

struct Question {
    title: String,
    message: String,
    accept: &'static str,
    destructive: bool,
}

impl Question {
    fn new(title: impl Into<String>, message: impl Into<String>, accept: &'static str) -> Self {
        Self {
            title: title.into(),
            message: message.into(),
            accept,
            destructive: false,
        }
    }

    fn dangerous(mut self) -> Self {
        self.destructive = true;
        self
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(super) enum FollowUp {
    #[default]
    Stay,
    Save,
    Leave,
}

pub(crate) struct Write {
    pub label: &'static str,
    pub(super) follow_up: FollowUp,
    kind: Work,
    _task: Task<()>,
}

enum Work {
    LocalNetwork,
    SaveProfile(Values),
    Install(Installing),
    WaitingForPackages,
    Other,
}

impl Write {
    pub(super) fn stop_message(&self) -> Option<&'static str> {
        match self.kind {
            Work::Install(_) => Some(
                "Stopped waiting for SSH. Installation may have started. Check the machine list before trying again.",
            ),
            Work::WaitingForPackages => Some(
                "Desktop setup paused. Package installation may continue on the machine. Return to its settings to finish setup.",
            ),
            _ => None,
        }
    }
}

impl MachinesPane {
    fn question(&self, op: &Operation) -> Option<Question> {
        let connected = self
            .data
            .current()
            .map_or("the connected server", |m| m.name.as_str());
        Some(match op {
            Operation::Connect(target) if target.unencrypted() => Question::new(
                format!("Connect to {}?", target.origin),
                "This connection uses unencrypted HTTP. Your token and data could be read in transit. Only continue on a trusted network.",
                "Connect",
            ),
            Operation::Invite => Question::new(
                "Create a one-time invite?",
                "Anyone with this code can add a machine to your Cloud account. Only share it with a machine you control.",
                "Create Invite",
            ),
            Operation::Add(request) => {
                let desktop = if request.desktop {
                    " It will also set up a Linux desktop and may install packages as an administrator."
                } else {
                    ""
                };
                Question::new(
                    format!("Add “{}” over SSH?", request.destination()),
                    format!(
                        "{connected} will install Codevisor on this host and link it to your Cloud account. SSH accepts new host keys automatically and rejects changed keys.{desktop}"
                    ),
                    "Install and Add",
                )
            }
            Operation::Join { code, .. } => Question::new(
                format!("Join this account on “{connected}”?"),
                format!(
                    "The account on {} that created this invite will gain access to this machine and its files. Only continue if you created the invite yourself.{}",
                    code.origin, code.warning().map_or_else(String::new, |warning| format!("\n\n{warning}"))
                ),
                "Join Account",
            ).dangerous(),
            Operation::Disconnect(target) => {
                let name = &target.name;
                let roles = self.data.held_roles(&target.machine_id);
                let handoff = if roles.is_empty() {
                    String::new()
                } else {
                    format!(" Cloud will need another machine for {}.", roles.join(", "))
                };
                Question::new(
                    format!("Disconnect “{name}”?"),
                    format!("“{name}” will be signed out of your Cloud account.{handoff} Its files will stay in place. Run codevisor auth login there to reconnect it."),
                    "Disconnect Machine",
                ).dangerous()
            }
            Operation::Desktop(action) => {
                let mut question = Question::new(
                    format!("{} on “{connected}”?", action.label()),
                    action.warning(),
                    action.label(),
                );
                question.destructive = action.destructive();
                question
            }
            Operation::DeleteProvider(id) => {
                let name = self
                    .data
                    .catalog
                    .account(id)
                    .map(|a| self.data.catalog.title(a, &self.data.machines))
                    .unwrap_or_else(|| id.clone());
                Question::new(
                    format!("Delete “{name}”?"),
                    self.data
                        .catalog
                        .removal(id, &self.data.machines, &self.data.sandboxes),
                    "Delete Provider",
                )
                .dangerous()
            }
            Operation::DeleteProfile(id) => {
                let name = self.data.catalog.profile(id).map_or(id, |p| &p.name);
                Question::new(
                    format!("Delete “{name}”?"),
                    "This profile won’t be available for new sandboxes.",
                    "Delete",
                )
                .dangerous()
            }
            Operation::Create(launch) => {
                let profile = self
                    .data
                    .catalog
                    .profile(&launch.profile_id)
                    .map_or("this profile", |p| p.name.as_str());
                Question::new(
                    format!("Create a sandbox with “{profile}”?"),
                    "Codevisor will prepare the project on a new machine. The provider may charge your account.",
                    "Create Sandbox",
                )
            }
            Operation::Lifecycle { target, action, profile } => {
                let name = &target.name;
                let detail = match (action, profile) {
                    (Lifecycle::Restore, Some(profile)) => format!(
                        "Workspace “{}” · Profile “{}”\n\n{}",
                        target.workspace_name.as_ref().unwrap_or(name), profile.name, action.warning()
                    ),
                    _ => action.warning().to_owned(),
                };
                let mut question = Question::new(
                    format!("{} “{name}”?", action.verb()),
                    detail,
                    action.verb(),
                );
                question.destructive = matches!(action, Lifecycle::Destroy | Lifecycle::Pause);
                question
            }
            Operation::Connect(_)
            | Operation::ContinueSetup(_)
            | Operation::Edit { .. }
            | Operation::Save(_)
            | Operation::Lan(_)
            | Operation::Enable(_) => return None,
        })
    }

    pub(super) fn withdraw_network_update(&mut self) {
        if self
            .write
            .as_ref()
            .is_some_and(|work| matches!(work.kind, Work::LocalNetwork))
        {
            self.write = None;
        }
    }

    pub(super) fn request(&mut self, operation: Operation, cx: &mut Context<Self>) {
        if self.write.is_some()
            || self.confirmation.is_some()
            || matches!(self.page, Page::KeyReview(_))
        {
            return;
        }
        if let Operation::Lan(allowed) = operation
            && !self.begin_network_update(allowed, cx)
        {
            return;
        }
        self.error = None;
        if !matches!(operation, Operation::Lan(_)) {
            self.read_error = None;
        }
        self.message = None;
        self.read = None;
        if let Some(q) = self.question(&operation) {
            self.scroll = gpui::ScrollHandle::new();
            self.focus_pending = true;
            self.confirmation = Some(Confirmation {
                title: q.title,
                message: q.message,
                accept: q.accept,
                destructive: q.destructive,
                operation,
            });
            cx.notify();
            return;
        }
        self.execute(operation, cx);
    }

    pub(super) fn confirm(&mut self, cx: &mut Context<Self>) {
        if let Some(confirmation) = self.confirmation.take() {
            self.scroll = gpui::ScrollHandle::new();
            self.focus_pending = true;
            if let Operation::Disconnect(target) = &confirmation.operation
                && self.removal(&target.machine_id).as_ref() != Some(target)
            {
                self.error = Some("This machine changed. Refresh before trying again.".into());
                cx.notify();
                return;
            }
            self.execute(confirmation.operation, cx);
        }
    }

    pub(super) fn installing(&self) -> Option<&Installing> {
        match &self.write.as_ref()?.kind {
            Work::Install(installation) => Some(installation),
            _ => None,
        }
    }

    fn execute(&mut self, operation: Operation, cx: &mut Context<Self>) {
        let Some(source) = Source::for_operation(&operation, &self.data, self.api.cloud.is_some())
        else {
            self.error = Some("This item has changed. Refresh and try again.".into());
            cx.notify();
            return;
        };
        let label = operation.progress();
        let kind = match (&self.page, &operation) {
            (_, Operation::Lan(_)) => Work::LocalNetwork,
            (Page::Editor(editor), Operation::Save(_)) if editor.editing_profile() => {
                Work::SaveProfile(editor.draft.clone())
            }
            (_, Operation::Add(request)) => {
                self.tick_seconds(cx);
                Work::Install(Installing::new(request))
            }
            (_, Operation::ContinueSetup(Progress::Wait(_))) => Work::WaitingForPackages,
            _ => Work::Other,
        };
        let fallback = match operation {
            Operation::Save(ref save) if save.name.is_some() => "Couldn’t save this profile.",
            Operation::Connect(_) => "Couldn’t connect to this Codevisor server.",
            Operation::Join { .. } => {
                "Couldn’t join this account. Check the connection and use a fresh one-time invite."
            }
            Operation::Invite => "Couldn’t create an invite. Check the server’s Cloud connection.",
            Operation::Disconnect(_) => {
                "Couldn’t disconnect this machine. Refresh its details before trying again."
            }
            Operation::Create(_) => "Couldn’t create the sandbox. Check the profile and project.",
            Operation::Lifecycle {
                action: Lifecycle::Restore,
                ..
            } => {
                "Couldn’t confirm this restore. Refresh Sandboxes and check the archive and profile before retrying."
            }
            Operation::Lifecycle { .. } => {
                "Couldn’t confirm the action on this sandbox. Refresh to check its current status."
            }
            _ => "Couldn’t complete this action.",
        };
        let task = desktop_ui::run(
            cx,
            operation.run(self.api.clone(), source),
            move |pane, result, cx| {
                let Some(work) = pane.write.take() else {
                    return;
                };
                pane.ticker = None;
                let rejected = matches!(&result, Err(_) | Ok(Done::Refused(_)));
                match result {
                    Err(_) if matches!(work.kind, Work::LocalNetwork) => {
                        pane.network_status = crate::network::ServerStatus::Unconfirmed;
                    }
                    Err(error) => {
                        pane.focus_pending = true;
                        pane.error = Some(match work.kind {
                            Work::Install(_) => enrollment_failure(&error),
                            _ if matches!(&pane.page, Page::Editor(editor) if editor.new_profile())
                                && error.downcast_ref::<desktop_core::ServerError>()
                                    .is_some_and(|server| server.status.as_u16() == 400) =>
                            {
                                "Couldn’t add this profile. Check the provider and profile settings.".into()
                            }
                            _ => failure(&error, fallback),
                        });
                    }
                    Ok(done) => pane.completed(done, work, cx),
                }
                pane.resume_profile_options(rejected, cx);
            },
        );
        self.write = Some(Write {
            label,
            kind,
            follow_up: FollowUp::Stay,
            _task: task,
        });
        cx.notify();
    }

    fn completed(&mut self, done: Done, work: Write, cx: &mut Context<Self>) {
        match done {
            Done::Connect(target) => {
                self.show(Page::Main, cx);
                cx.emit(MachineEvent::Connect(target.origin, target.token));
                return;
            }
            Done::Invite(invite) => return self.show_invite(invite, cx),
            Done::Joined => {
                self.home(cx);
                self.message = Some(
                    "Machine registered. Check Codevisor Cloud below for connection status.".into(),
                );
            }
            Done::Choose(field) => {
                self.focus_pending = true;
                if let Page::Editor(editor) = &mut self.page {
                    editor.offer(*field);
                }
                return;
            }
            Done::Refused(invalid) => {
                self.focus_pending = true;
                if let Page::Editor(editor) = &mut self.page {
                    editor.refuse(invalid);
                }
                return;
            }
            Done::Added(added) => {
                self.show(Page::Added(added), cx);
                self.refresh(cx);
            }
            Done::Disconnected(target) => {
                self.data.machines.retain(|m| m.id != target.machine_id);
                if let Some(device_id) = target.device_id {
                    cx.emit(MachineRequest::Disconnected { device_id });
                }
                self.home(cx);
                self.message = Some(format!("Disconnected {}.", target.name));
            }
            Done::Lan { denied } => {
                self.network_status = crate::network::ServerStatus::permission(denied);
                cx.notify();
                return;
            }
            Done::Desktop(outcome) => {
                self.detail.desktop = Some(outcome.status);
                match outcome.next {
                    Next::Ask(next) => return self.request(Operation::Desktop(next), cx),
                    Next::Continue(progress) => {
                        return self.execute(Operation::ContinueSetup(progress), cx);
                    }
                    Next::Fail(message) => self.error = Some(message.into()),
                    Next::Ready => {
                        self.refresh(cx);
                        self.resume_polling(cx);
                    }
                }
            }
            Done::Enabled(consent) => {
                self.data.consent = Some(consent);
                if let Some(archive) = self.open_archive.take() {
                    self.show_archive(archive, cx);
                } else {
                    self.home(cx);
                }
            }
            Done::AddedProvider(account) => {
                let id = account.id.clone();
                self.data.provider_added(account);
                self.show(Page::Main, cx);
                self.open_profile(id, None, cx);
            }
            Done::SavedProfile(profile) => self.profile_saved(work, profile, cx),
            Done::Created(sandbox) => {
                let id = sandbox.id.clone();
                self.data.sandboxes.retain(|s| s.id != id);
                self.data.sandboxes.insert(0, *sandbox);
                self.open_sandbox(id, cx);
            }
            Done::ChangedSandbox(sandbox) => {
                if let Some(previous) = self.data.sandboxes.iter_mut().find(|s| s.id == sandbox.id)
                {
                    *previous = *sandbox;
                }
                self.refresh(cx);
                self.resume_polling(cx);
            }
            Done::DeletedSandbox(id) => {
                self.data.sandboxes.retain(|s| s.id != id);
                self.home(cx);
                self.message =
                    Some("Destruction requested. Check the sandbox list for progress.".into());
            }
            Done::Updated => self.home(cx),
        }
        cx.emit(MachineEvent::Changed);
    }

    fn profile_saved(
        &mut self,
        work: Write,
        profile: crate::catalog::Profile,
        cx: &mut Context<Self>,
    ) {
        let next = match (work.kind, &mut self.page) {
            (Work::SaveProfile(saved), Page::Editor(editor)) => {
                editor.did_save(saved, &profile);
                Some((work.follow_up, editor.dirty()))
            }
            _ => None,
        };
        let profiles = &mut self.data.catalog.profiles;
        if let Some(previous) = profiles.iter_mut().find(|p| p.id == profile.id) {
            *previous = profile;
        } else {
            profiles.push(profile);
        }
        match next {
            None => self.home(cx),
            Some((FollowUp::Leave, _)) => self.finish_editing(cx),
            Some((FollowUp::Save, true)) => self.submit(cx),
            _ => {}
        }
    }
}
