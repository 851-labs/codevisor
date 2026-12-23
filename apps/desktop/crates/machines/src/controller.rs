use crate::{
    Lan, MachineEvent, MachinesPane, Page,
    fields::Values,
    operation::{Done, Operation, failure},
    sandbox::Lifecycle,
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
    saved: Option<Values>,
    _task: Task<()>,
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
                    format!("Add “{}” over SSH?", request.ssh),
                    format!(
                        "{connected} will install Codevisor on this host and link it to your Cloud account.{desktop}"
                    ),
                    "Install and Add",
                )
            }
            Operation::Join { .. } => Question::new(
                format!("Join this account on “{connected}”?"),
                "The account that created this invite will gain access to the machine. Only proceed if you created the invite yourself.",
                "Join Account",
            ),
            Operation::Disconnect(id) => {
                let name = self.data.machine(id).map_or(id, |m| &m.name);
                Question::new(
                    format!("Disconnect “{name}”?"),
                    format!("“{name}” will be signed out of your cloud account. Nothing on the machine itself is changed. Run codevisor auth login there to reconnect it."),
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
            Operation::Lifecycle { id, action } => {
                let name = self.data.sandbox(id).map_or(id, |s| &s.name);
                let mut question = Question::new(
                    format!("{} “{name}”?", action.verb()),
                    action.warning(),
                    action.verb(),
                );
                question.destructive = matches!(action, Lifecycle::Destroy | Lifecycle::Pause);
                question
            }
            Operation::Connect(_)
            | Operation::Edit { .. }
            | Operation::Save(_)
            | Operation::Lan(_)
            | Operation::Enable(_) => return None,
        })
    }

    /// The only entry to a mutation. A confirmation owns its exact operation
    /// and is consumed before dispatch, so double-clicks cannot submit twice.
    pub(super) fn request(&mut self, operation: Operation, cx: &mut Context<Self>) {
        if self.write.is_some() || self.confirmation.is_some() {
            return;
        }
        self.error = None;
        self.message = None;
        if let Some(q) = self.question(&operation) {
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
            self.execute(confirmation.operation, cx);
        }
    }

    fn execute(&mut self, operation: Operation, cx: &mut Context<Self>) {
        self.read = None;
        let label = operation.progress();
        let saved = match &self.page {
            Page::Editor(editor)
                if editor.editing_profile() && matches!(operation, Operation::Save(_)) =>
            {
                Some(editor.draft.clone())
            }
            _ => None,
        };
        let fallback = match operation {
            Operation::Connect(_) => "Couldn’t connect to this Codevisor server.",
            Operation::Add(_) => {
                "Couldn’t add this machine. Check the SSH destination, key and firewall."
            }
            _ => "Couldn’t complete this action.",
        };
        let task = desktop_ui::run(
            cx,
            operation.run(self.api.clone()),
            move |pane, result, cx| {
                let Some(work) = pane.write.take() else {
                    return;
                };
                match result {
                    Err(error) => {
                        pane.error = Some(failure(&error, fallback));
                    }
                    Ok(done) => pane.completed(done, work, cx),
                }
            },
        );
        self.write = Some(Write {
            label,
            saved,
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
            Done::Choose(field) => {
                if let Page::Editor(editor) = &mut self.page {
                    editor.offer(*field);
                }
                return;
            }
            Done::Refused(invalid) => {
                if let Page::Editor(editor) = &mut self.page {
                    editor.refuse(invalid);
                }
                return;
            }
            Done::Added(added) => {
                self.home(cx);
                self.message = Some(added.message());
            }
            Done::Disconnected(roster) => {
                self.data.machines = roster.machines;
                self.home(cx);
            }
            Done::Lan { enabled, denied } => self.lan = Some(Lan { enabled, denied }),
            Done::Desktop(outcome) => {
                self.detail.desktop = Some(outcome.status);
                self.error = outcome.failure.map(String::from);
                if let Some(next) = outcome.ask {
                    self.request(Operation::Desktop(next), cx);
                }
            }
            Done::Enabled(consent) => {
                self.data.consent = Some(consent);
                self.home(cx);
            }
            Done::AddedProvider(account) => {
                let id = account.id.clone();
                self.data.provider_added(account);
                self.show(Page::Main, cx);
                self.open_profile(id, None, cx);
            }
            Done::SavedProfile(profile) => {
                if let Some(previous) = self
                    .data
                    .catalog
                    .profiles
                    .iter_mut()
                    .find(|p| p.id == profile.id)
                {
                    *previous = profile;
                } else {
                    self.data.catalog.profiles.push(profile);
                }
                self.profile_saved(work, cx);
            }
            Done::Created(sandbox) => {
                let id = sandbox.id.clone();
                self.data.sandboxes.retain(|s| s.id != id);
                self.data.sandboxes.insert(0, *sandbox);
                self.open_sandbox(id, cx);
            }
            Done::Updated if matches!(self.page, Page::Sandbox { .. }) => self.refresh(cx),
            Done::Updated | Done::DeletedSandbox => self.home(cx),
        }
        cx.emit(MachineEvent::Changed);
    }

    fn profile_saved(&mut self, work: Write, cx: &mut Context<Self>) {
        let (Some(saved), Page::Editor(editor)) = (work.saved, &mut self.page) else {
            self.home(cx);
            return;
        };
        editor.did_save(saved);
        match work.follow_up {
            FollowUp::Leave => self.finish_editing(cx),
            FollowUp::Save if editor.dirty() => self.submit(cx),
            _ => {}
        }
    }
}
