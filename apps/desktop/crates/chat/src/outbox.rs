mod bot;
mod delivery;
mod lifecycle;
mod queue;
mod receipt;
mod retry;
mod snapshot;
#[cfg(test)]
mod tests;
mod updates;

use crate::{
    BotState, ChatPane,
    action::{Effect, Prompt, SessionApi, SteerAction},
    attachments::Chip,
    retention::SessionKey,
    session::{Detail, SessionReads},
    submission::PromptSource,
};
use delivery::{Attempt, Deliveries, QueueSnapshot};
pub(crate) use delivery::{Message, Notice};
use desktop_core::ConnectionId;
use desktop_transcript::SessionSummaryUpdate;
use desktop_ui::run;
use gpui::{
    App, AppContext, Context, Entity, EventEmitter, Global, ScrollHandle, Task, WeakEntity, Window,
};
use lifecycle::retire_replaced;
pub(crate) use lifecycle::track_upload;
pub use lifecycle::{disconnect_outboxes, reset_outboxes};
use queue::QueueState;
pub use retry::first_prompt_received;
use snapshot::Persistence;
pub use snapshot::{OpeningBatch, OpeningMessage, OutboxSnapshot, WakeMessage};
use std::collections::HashMap;

#[derive(Default)]
struct Pending {
    open: HashMap<SessionKey, WeakEntity<Outbox>>,
    retained: HashMap<SessionKey, Entity<Outbox>>,
    uploads: HashMap<gpui::EntityId, (ConnectionId, WeakEntity<Chip>)>,
    actions: Vec<(ConnectionId, Task<()>)>,
}
impl Global for Pending {}

pub fn sync_bot_states(
    connection: ConnectionId,
    resolve: impl Fn(&str, &App) -> BotState,
    cx: &mut App,
) {
    let sessions: Vec<_> = cx
        .default_global::<Pending>()
        .open
        .values()
        .filter_map(WeakEntity::upgrade)
        .collect();
    for outbox in sessions {
        let api = &outbox.read(cx).api;
        if api.client.connection_id() != connection {
            continue;
        }
        let state = resolve(&api.session, cx);
        outbox.update(cx, |outbox, cx| outbox.set_bot_state(state, cx));
    }
}

pub(crate) struct Outbox {
    api: SessionApi,
    pub bot: BotState,
    pub entries: Deliveries,
    pub scroll: ScrollHandle,
    pub steer_task: Option<Task<()>>,
    harness: String,
    gate: Option<String>,
    update_task: Option<Task<()>>,
    pub(super) reads: SessionReads,
    next_sequence: u64,
    queue_task: Option<Task<()>>,
    earlier_task: Option<Task<()>>,
    queue: QueueState,
    empty_queue_at: Option<u64>,
    requests: HashMap<String, Task<()>>,
    progress: Vec<Task<()>>,
    echo_checks: HashMap<String, Task<()>>,
    persistence: Persistence,
}

struct Finished {
    error: Option<String>,
}
impl EventEmitter<Finished> for Outbox {}

impl ChatPane {
    pub(super) fn push_prompt(
        &mut self,
        prompt: Prompt,
        source: PromptSource,
        cx: &mut Context<Self>,
    ) -> bool {
        if !self.can_compose(cx)
            || !self.outbox.read(cx).active()
            || prompt.delivery.is_bot() != self.bot.conversation()
        {
            return false;
        }
        let files = match source {
            PromptSource::Draft => self.files.clone(),
            PromptSource::Command => Vec::new(),
        };
        let idle_draft =
            matches!(source, PromptSource::Draft) && self.question.is_none() && !self.running();
        if !self
            .outbox
            .update(cx, |outbox, cx| outbox.push(prompt, files, idle_draft, cx))
        {
            return false;
        }
        if matches!(source, PromptSource::Draft) {
            self.files.clear();
        }
        self.transcript
            .update(cx, |pane, cx| pane.follow_latest(cx));
        cx.notify();
        true
    }
}

impl Outbox {
    fn new(api: SessionApi) -> Self {
        let runner = api.client.is_runner();
        Self {
            entries: Deliveries::new(runner),
            reads: SessionReads::new(runner.then(|| api.client.connection_id())),
            api,
            bot: BotState::Loading,
            scroll: ScrollHandle::new(),
            steer_task: None,
            harness: String::new(),
            gate: None,
            update_task: None,
            next_sequence: 0,
            queue_task: None,
            earlier_task: None,
            queue: QueueState::default(),
            empty_queue_at: None,
            requests: HashMap::new(),
            progress: Vec::new(),
            echo_checks: HashMap::new(),
            persistence: Persistence::default(),
        }
    }

    fn obtain(api: &SessionApi, cx: &mut App) -> Entity<Self> {
        let key = SessionKey::new(api);
        let existing = cx
            .default_global::<Pending>()
            .open
            .get(&key)
            .and_then(WeakEntity::upgrade);
        existing.unwrap_or_else(|| {
            let entity = cx.new(|cx| {
                let mut outbox = Self::new(api.clone());
                outbox.watch_updates(cx);
                outbox
            });
            let pending = cx.default_global::<Pending>();
            pending.open.retain(|_, old| old.upgrade().is_some());
            pending.open.insert(key, entity.downgrade());
            entity
        })
    }

    pub fn attach(
        api: &SessionApi,
        window: &mut Window,
        cx: &mut Context<ChatPane>,
    ) -> Entity<Self> {
        let outbox = Self::obtain(api, cx);
        Self::watch_queue(&outbox, cx);
        cx.subscribe_in(
            &outbox,
            window,
            |pane, outbox, event: &Finished, window, cx| {
                if !outbox.read(cx).active() {
                    return;
                }
                if let Some(error) = &event.error {
                    pane.error = Some(error.clone());
                }
                pane.changed(window, cx);
                cx.notify();
            },
        )
        .detach();
        Self::watch_receipts(&outbox, window, cx);
        let mut empty = outbox.read(cx).entries.is_empty();
        let mut turn_id: Option<String> = None;
        cx.observe_in(&outbox, window, move |pane, outbox, window, cx| {
            pane.sync_bot_state(window, cx);
            pane.sync_bot_outbox(cx);
            let turn = outbox.read(cx).turn_prompt(&pane.api).map(|(id, _)| id);
            if turn_id.as_deref() != turn {
                turn_id = turn.map(str::to_owned);
                pane.update_history(cx);
            }
            let now_empty = outbox.read(cx).entries.is_empty();
            if now_empty != empty {
                empty = now_empty;
                pane.refresh_model_picker(cx);
            }
            cx.notify();
        })
        .detach();
        outbox
    }

    pub(crate) fn turn_prompt(&self, api: &SessionApi) -> Option<(&str, &str)> {
        let server = api.client.verified_server_id()?;
        (self.bot == BotState::Ordinary
            && self.api.client.connection_id() == api.client.connection_id()
            && self.bound_to(server, &api.session))
        .then(|| self.entries.turn_prompt())
        .flatten()
    }

    pub fn set_bot_state(&mut self, state: BotState, cx: &mut Context<Self>) {
        if !self.active() || self.bot == state {
            return;
        }
        self.bot = state;
        if state != BotState::Ordinary {
            self.reset_queue();
        }
        self.drain(cx);
    }

    fn push(
        &mut self,
        mut prompt: Prompt,
        files: Vec<Entity<Chip>>,
        idle_draft: bool,
        cx: &mut Context<Self>,
    ) -> bool {
        let bot = prompt.delivery.is_bot();
        if bot {
            prompt.attachments = files
                .iter()
                .enumerate()
                .map(|(index, chip)| chip.read(cx).pending_attachment(&prompt.message_id, index))
                .collect();
        }
        for chip in &files {
            Chip::resume_staged(chip, &self.api.client, cx);
            Self::observe_upload(chip, cx);
        }
        self.empty_queue_at = None;
        if !self.entries.submit(prompt, files, idle_draft) {
            return false;
        }
        if bot {
            self.schedule_progress(cx);
        }
        self.scroll.scroll_to_bottom();
        self.drain(cx);
        true
    }

    fn observe_upload(chip: &Entity<Chip>, cx: &mut Context<Self>) {
        if chip.read(cx).attachment().is_none() {
            cx.observe(chip, |this, _, cx| this.drain(cx)).detach();
        }
    }

    fn install(&mut self, detail: &Detail) -> bool {
        let rollback = self.reads.cursor().is_some_and(|c| c > detail.event_cursor);
        if !self.active()
            || detail.runner != self.api.client.is_runner()
            || !detail.belongs_to(&self.api.session)
            || !self.reads.install(detail.read, detail.event_cursor)
        {
            return false;
        }
        if rollback {
            self.reset_queue();
            self.next_sequence = 0;
            self.echo_checks.clear();
            self.entries.forget_confirmations();
            self.persistence.rewind();
        }
        self.install_gate(detail);
        self.entries.finish_wake(Some(detail));
        true
    }

    pub fn reconcile(&mut self, detail: &Detail, cx: &mut Context<Self>) {
        if !self.install(detail) {
            if !detail.runner && self.reads.cursor().is_some_and(|c| c > detail.event_cursor) {
                self.publish_queue(None, cx);
            }
            return;
        }
        if self.bot == BotState::Ordinary {
            self.reconcile_queue(detail, cx);
        } else {
            self.drain(cx);
        }
    }

    fn delivery_idle(&self) -> bool {
        self.steer_task.is_none() && self.requests.is_empty() && self.entries.is_empty()
    }

    pub(crate) fn accept_rename(
        &self,
        api: &SessionApi,
        detail: &mut Detail,
        update: &SessionSummaryUpdate,
    ) -> bool {
        self.bot == BotState::Ordinary
            && !api.client.is_runner()
            && api.client.connection_id() == update.connection_id
            && self.api.client.connection_id() == update.connection_id
            && self.api.session == api.session
            && detail.session.id == api.session
            && self.bound_to(&detail.session.server_id, &api.session)
            && !self.paused()
            && self.queue_task.is_none()
            && self.delivery_idle()
            && self.empty_queue_at == Some(detail.event_cursor)
            && self.reads.current(detail.read, detail.event_cursor)
            && detail.accept_rename(update)
    }

    pub fn steer(&mut self, id: &str, action: SteerAction, cx: &mut Context<Self>) {
        if self.steer_task.is_some()
            || self.bot != BotState::Ordinary
            || (matches!(action, SteerAction::SendNow) && self.paused())
        {
            return;
        }
        let Some(id) = self.entries.waiting_on_tool(id) else {
            return;
        };
        let api = self.api.clone();
        let id = id.to_owned();
        self.steer_task = Some(run(
            cx,
            async move { api.steer(id, action).await },
            |this, result, cx| {
                if !this.active() {
                    return;
                }
                this.steer_task = None;
                if let Ok(Effect::Removed(id)) = &result {
                    this.invalidate_queue();
                    this.entries.withdraw(id);
                }
                cx.emit(Finished {
                    error: result.err().map(|e| e.to_string()),
                });
                this.drain(cx);
            },
        ));
        cx.notify();
    }

    pub fn discard(&mut self, id: &str, cx: &mut Context<Self>) {
        self.entries.discard(id);
        self.drain(cx);
    }

    fn drain(&mut self, cx: &mut Context<Self>) {
        if !self.active() {
            return;
        }
        cx.notify();
        if self.bot == BotState::Archived {
            self.entries.archived();
        }
        self.echo_checks
            .retain(|id, _| self.entries.awaiting_echo(id));
        self.persist(cx);
        let key = SessionKey::new(&self.api);
        if !self.entries.needs_retention() && self.steer_task.is_none() {
            cx.default_global::<Pending>().retained.remove(&key);
            return;
        }
        let entity = cx.entity();
        cx.default_global::<Pending>().retained.insert(key, entity);
        if self.paused() || !self.bot.writable() {
            return;
        }
        while let Some(prompt) = self.next_prompt(cx) {
            self.send(prompt, cx);
        }
    }

    fn next_prompt(&mut self, cx: &App) -> Option<Prompt> {
        while let Some(entry) = self.entries.ready() {
            if entry.delivery().is_bot() != self.bot.conversation() {
                entry.state = Attempt::Failed("The chat changed before delivery.".into());
                continue;
            }
            if let Some(error) = entry.files.iter().find_map(|f| f.read(cx).error()) {
                entry.state = Attempt::Failed(error.to_owned());
                continue;
            }
            let refs = entry
                .files
                .iter()
                .map(|f| f.read(cx).attachment().cloned())
                .collect::<Option<_>>()?;
            return Some(entry.start(refs));
        }
        None
    }
}
