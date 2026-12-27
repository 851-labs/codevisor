mod attachments;
mod catalog;
mod commands;
mod delivery;
mod destination;
pub(crate) use destination::RememberedDestination;
mod draft;
mod files;
mod fleet;
mod following;
#[cfg(all(
    debug_assertions,
    feature = "ui-frames",
    any(target_os = "macos", target_os = "linux")
))]
mod frame;
mod machine_picker;
mod menus;
mod pending;
mod popup;
mod projects;
mod promotion;
mod restart;
mod run_controls;
mod runner;
mod sandbox;
mod start;
mod submission;
mod target;
#[cfg(test)]
mod tests;
mod updates;
mod view;

use crate::profile::{Profile, ServerState};
use catalog::ModelSelection;
use desktop_chat::{
    composer,
    model_picker::{Catalog, ModelPreferences},
};
use desktop_core::{Client, navigation::Pane};
use desktop_projects::ProjectPreferences;
use draft::ActiveDraft;
pub use draft::LaunchDraft;
pub(crate) use files::discard_staged;
pub(crate) use fleet::Route;
use gpui::{Context, Entity, EventEmitter, FocusHandle, Focusable, Task, Window, prelude::*};
use gpui_component::input::{InputEvent, TextareaState};
use menus::Menu;
pub(crate) use pending::{Origin, PendingSnapshot};
pub use promotion::Promoted;
use promotion::Promotion;
pub use start::Existing;
use start::{Chat, Identity};
use target::{Control, Target};

pub enum LaunchEvent {
    RecoverDraft,
    RecheckSideChat,
    Edited,
    Started(uuid::Uuid),
    OpenExisting {
        pane: String,
        session: String,
    },
    Failed,
    Sent(Box<Pane>, desktop_core::ConnectionId),
    Account,
    Machines {
        sandboxes: bool,
    },
    Connect {
        device: String,
        sandbox: Option<String>,
    },
    AddProject(String),
    CheckoutReady(
        desktop_core::ConnectionId,
        Option<desktop_projects::Selection>,
    ),
    Preferred(desktop_core::ConnectionId, (String, String)),
    Destination(Option<Box<RememberedDestination>>),
    Settings,
    ManageProjects(Option<String>),
}

pub struct Launcher {
    draft: ActiveDraft,
    profile: gpui::WeakEntity<Profile>,
    scope: String,
    fleet: fleet::Fleet,
    sandbox: sandbox::Setup,
    worktree: Option<Entity<desktop_transcript::LiveWorktree>>,
    attachments: attachments::Attachments,
    commands: commands::Commands,
    promotion: Promotion,
    reconsider_after_staging: bool,
    last_check: Option<promotion::Activity>,
    pane_cwd: Option<String>,
    side_instance: Option<String>,
    popup_height: f32,
    send_error: Option<String>,
    client: Client,
    focus: FocusHandle,
    editor: Entity<TextareaState>,
    following: Option<following::Following>,
    selection: ModelSelection,
    catalog: Catalog,
    loading: Option<Task<()>>,
    resolving: Option<Task<()>>,
    sending: Option<Task<()>>,
    checkout: Option<submission::Checkout>,
    waiting: Option<std::rc::Rc<updates::Hold>>,
    update_observer: Option<(desktop_core::ConnectionId, Task<()>)>,
    error: Option<String>,
    menu: Option<Menu>,
}

impl EventEmitter<LaunchEvent> for Launcher {}
impl EventEmitter<desktop_chat::ManageHarnesses> for Launcher {}

impl Launcher {
    pub fn new(
        client: Client,
        owner: &crate::profile::sidebar::Owner,
        profile: &Entity<Profile>,
        state: &ServerState,
        source: Origin,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let drafts = profile.read(cx).drafts.clone();
        if let Some(profile) = drafts.attachments.parent() {
            ModelPreferences::install(profile, cx);
        }
        let storage = match &source {
            Origin::Normal(Some(side)) => crate::drafts::side_storage(owner, &side.workspace),
            _ => owner.chat_storage(),
        };
        let (draft, text) = ActiveDraft::restore(
            owner.server.clone(),
            storage,
            drafts,
            state,
            source,
            cx.try_global::<ProjectPreferences>(),
        );
        let editor = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(1, 13)
                .submit_on_enter(true)
                .placeholder("Do something")
        });
        if !text.is_empty() {
            editor.update(cx, |input, cx| {
                input.set_value(draft.quote_links.restore(text), window, cx);
                let end = input.text().len();
                input.set_selected_range(end..end, cx);
            });
        }
        cx.subscribe_in(
            &editor,
            window,
            |this, _, event: &InputEvent, window, cx| match event {
                InputEvent::Change => {
                    if !this.readonly() {
                        this.save_draft(cx);
                        if this.draft.target.pane().is_none()
                            && this.editor.focus_handle(cx).is_focused(window)
                        {
                            cx.emit(LaunchEvent::Edited);
                        }
                        this.sync_commands(cx);
                        cx.notify();
                    }
                }
                InputEvent::PressEnter { shift: false, .. } => this.submit(window, cx),
                _ => {}
            },
        )
        .detach();
        cx.observe(&editor, |this, _, cx| this.sync_commands(cx))
            .detach();
        let mut launcher = Self {
            client,
            focus: cx.focus_handle(),
            editor,
            following: None,
            scope: owner.pending_scope(),
            profile: profile.downgrade(),
            draft,
            fleet: Default::default(),
            sandbox: Default::default(),
            worktree: None,
            attachments: Default::default(),
            commands: Default::default(),
            promotion: Default::default(),
            reconsider_after_staging: false,
            last_check: None,
            pane_cwd: None,
            side_instance: owner.instance().map(str::to_owned),
            popup_height: 208.,
            send_error: None,
            selection: ModelSelection::Empty,
            catalog: Catalog::default(),
            loading: None,
            resolving: None,
            sending: None,
            checkout: None,
            waiting: None,
            update_observer: None,
            error: None,
            menu: None,
        };
        cx.on_release(|launcher, cx| launcher.attachments.release(cx))
            .detach();
        launcher.observe_pickers(window, cx);
        if !launcher.draft.next.is_empty() {
            launcher.prepare_following(window, cx);
        }
        launcher.reserve_pane(cx);
        launcher.load_previews(&launcher.draft.files, cx);
        launcher.load_previews(&launcher.draft.next.files, cx);
        launcher.sync_commands(cx);
        launcher.reload(cx);
        launcher
    }

    fn save_draft(&mut self, cx: &Context<Self>) {
        if !matches!(self.promotion, Promotion::Locked) {
            let (text, links) = composer::QuoteLinks::capture(self.editor.read(cx));
            self.draft.quote_links = links;
            self.draft.save(&text);
        }
    }

    pub fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(view) = self.git_prompt() {
            view.focus_handle(cx).focus(window, cx);
        } else if let Some(preview) = &self.attachments.preview {
            preview.update(cx, |view, cx| view.focus_attachment(window, cx));
        } else if let Some(picker) = self.model_picker() {
            picker.focus_handle(cx).focus(window, cx);
        } else if self.writing_follow_up()
            && let Some(next) = &self.following
        {
            next.editor.update(cx, |input, cx| input.focus(window, cx));
        } else {
            self.editor.update(cx, |input, cx| input.focus(window, cx));
        }
    }

    pub fn insert(&mut self, text: String, window: &mut Window, cx: &mut Context<Self>) {
        if self.writing_follow_up()
            && let Some(next) = &self.following
        {
            next.editor
                .update(cx, |input, cx| composer::insert(input, text, window, cx));
            self.focus(window, cx);
            return;
        }
        if self.readonly() {
            return;
        }
        self.editor
            .update(cx, |input, cx| composer::insert(input, text, window, cx));
        self.save_draft(cx);
        self.focus(window, cx);
    }

    pub fn model_status(&self, connection: desktop_core::ConnectionId) -> desktop_onboarding::Step {
        use desktop_onboarding::Step;
        if self.connection() != Some(connection) {
            Step::Skipped
        } else if !self.models_ready() || self.selection.pending() {
            Step::Running
        } else if self.catalog.has_models() {
            Step::Done
        } else if self.error.is_some() {
            Step::Failed
        } else {
            Step::Skipped
        }
    }

    pub fn retry_models(&mut self, cx: &mut Context<Self>) {
        Catalog::forget_directory(&self.client, self.cwd(), cx);
        self.reload(cx);
    }

    pub(crate) fn models_ready(&self) -> bool {
        self.loading.is_none()
            && (!self.draft.target.pending() || self.draft.identity.created())
            && self.runner_ready()
    }

    fn readonly(&self) -> bool {
        self.attachments.preview.is_some() || self.busy()
    }

    fn sending(&self) -> bool {
        self.sending.is_some() || self.checkout.is_some()
    }

    fn busy(&self) -> bool {
        self.sending()
            || self.fleet.switching()
            || self.sandbox.busy()
            || matches!(self.promotion, Promotion::Locked)
    }

    fn configuration_locked(&self) -> bool {
        self.readonly() || self.draft.identity.configuration_bound()
    }
}
