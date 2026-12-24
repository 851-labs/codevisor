mod bot;
mod delivery;
mod lifecycle;
mod retry;
mod snapshot;
#[cfg(test)]
mod tests;

use crate::{
    BotState, ChatPane,
    action::{Effect, Prompt, SessionApi, SteerAction},
    attachments::Chip,
    retention::SessionKey,
    session::{Detail, Echoes, Queued, RunnerRead, SessionReads},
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
pub use retry::first_prompt_received;
pub use snapshot::OutboxSnapshot;
use snapshot::Persistence;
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
    paused: bool,
    pub(super) reads: SessionReads,
    next_sequence: u64,
    queue_task: Option<Task<()>>,
    empty_queue_at: Option<u64>,
    requests: HashMap<String, Task<()>>,
    progress: Vec<Task<()>>,
    persistence: Persistence,
}

struct Finished {
    error: Option<String>,
}
impl EventEmitter<Finished> for Outbox {}

struct VisibleQueue {
    cursor: u64,
    read: Option<RunnerRead>,
    items: Option<Vec<Queued>>,
    earlier: Option<Echoes>,
}
impl EventEmitter<VisibleQueue> for Outbox {}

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
            paused: false,
            next_sequence: 0,
            queue_task: None,
            empty_queue_at: None,
            requests: HashMap::new(),
            progress: Vec::new(),
            persistence: Persistence::default(),
        }
    }

    pub fn attach(
        api: &SessionApi,
        window: &mut Window,
        cx: &mut Context<ChatPane>,
    ) -> Entity<Self> {
        let key = SessionKey::new(api);
        let existing = cx
            .default_global::<Pending>()
            .open
            .get(&key)
            .and_then(WeakEntity::upgrade);
        let outbox = existing.unwrap_or_else(|| {
            let entity = cx.new(|_| Self::new(api.clone()));
            let pending = cx.default_global::<Pending>();
            pending.open.retain(|_, old| old.upgrade().is_some());
            pending.open.insert(key, entity.downgrade());
            entity
        });
        cx.subscribe(&outbox, |pane, outbox, queue: &VisibleQueue, cx| {
            if outbox.read(cx).bot != BotState::Ordinary
                || !outbox.read(cx).reads.current(queue.read, queue.cursor)
            {
                return;
            }
            let Some(detail) = pane
                .detail
                .as_mut()
                .filter(|d| d.event_cursor == queue.cursor && d.read == queue.read)
            else {
                return;
            };
            if let Some(items) = &queue.items {
                detail.prompt_queue.clone_from(items);
            }
            if let Some(echoes) = &queue.earlier {
                detail.earlier_echoes.clone_from(echoes);
            }
            outbox.update(cx, |outbox, cx| {
                if queue.earlier.is_some() {
                    outbox.next_sequence = detail.next_sequence();
                }
                let snapshot = if queue.items.is_some() {
                    QueueSnapshot::Visible
                } else {
                    QueueSnapshot::Ordinary
                };
                outbox.entries.reconcile(detail, snapshot);
                outbox.drain(cx);
            });
        })
        .detach();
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
        let mut empty = outbox.read(cx).entries.is_empty();
        cx.observe_in(&outbox, window, move |pane, outbox, window, cx| {
            pane.sync_bot_state(window, cx);
            pane.sync_bot_outbox(cx);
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

    pub fn set_bot_state(&mut self, state: BotState, cx: &mut Context<Self>) {
        if !self.active() || self.bot == state {
            return;
        }
        self.bot = state;
        if state != BotState::Ordinary {
            self.queue_task = None;
            self.empty_queue_at = None;
        }
        self.drain(cx);
    }

    pub fn push(&mut self, mut prompt: Prompt, files: Vec<Entity<Chip>>, cx: &mut Context<Self>) {
        if !self.bot.writable() || prompt.delivery.is_bot() != self.bot.conversation() {
            return;
        }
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
        self.entries.push(prompt, files);
        if bot {
            self.schedule_progress(cx);
        }
        self.scroll.scroll_to_bottom();
        self.drain(cx);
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
            self.queue_task = None;
            self.next_sequence = 0;
            self.entries.forget_confirmations();
            self.persistence.rewind();
        }
        self.paused = detail.update_gate.is_some();
        true
    }

    pub fn reconcile(&mut self, detail: &Detail, cx: &mut Context<Self>) {
        if !self.install(detail) {
            return;
        }
        if self.bot == BotState::Ordinary {
            self.reconcile_queue(detail, cx);
        } else {
            self.drain(cx);
        }
    }

    pub fn reconcile_queue(&mut self, detail: &Detail, cx: &mut Context<Self>) {
        if self.active() && self.reads.current(detail.read, detail.event_cursor) {
            self.entries.reconcile(detail, QueueSnapshot::Ordinary);
            self.load_queue(detail, cx);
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
            && !self.paused
            && self.queue_task.is_none()
            && self.delivery_idle()
            && self.empty_queue_at == Some(detail.event_cursor)
            && self.reads.current(detail.read, detail.event_cursor)
            && detail.accept_rename(update)
    }

    fn record_queue(&mut self, queue: &VisibleQueue, was_empty: bool) {
        self.empty_queue_at = (was_empty
            && self.delivery_idle()
            && self.reads.current(queue.read, queue.cursor)
            && queue.items.as_ref().is_some_and(Vec::is_empty))
        .then_some(queue.cursor);
    }

    fn load_queue(&mut self, detail: &Detail, cx: &mut Context<Self>) {
        self.empty_queue_at = None;
        let was_empty = detail.prompt_queue.is_empty() && self.delivery_idle();
        let api = self.api.clone();
        let cursor = detail.event_cursor;
        let read = detail.read;
        let gap = if self.entries.is_empty() {
            Ok(None)
        } else {
            detail.gap(self.next_sequence)
        };
        if matches!(gap, Ok(None)) {
            self.next_sequence = detail.next_sequence();
        }
        let fetch_queue = !detail.runner;
        if !fetch_queue && !matches!(gap, Ok(Some(_))) {
            self.queue_task = None;
            return;
        }
        self.queue_task = Some(run(
            cx,
            async move {
                let items = if fetch_queue {
                    api.visible_queue().await.ok()
                } else {
                    None
                };
                let earlier = match gap {
                    Ok(Some(gap)) => gap.read(&api).await.ok(),
                    _ => None,
                };
                Ok(VisibleQueue {
                    cursor,
                    read,
                    items,
                    earlier,
                })
            },
            move |this, result, cx| {
                if read.is_some() && !this.reads.current(read, cursor) {
                    return;
                }
                this.queue_task = None;
                if this.active()
                    && let Ok(queue) = result
                {
                    this.record_queue(&queue, was_empty);
                    if queue.items.is_some() || queue.earlier.is_some() {
                        cx.emit(queue);
                    }
                }
            },
        ));
    }

    pub fn steer(&mut self, id: &str, action: SteerAction, cx: &mut Context<Self>) {
        if self.steer_task.is_some() || self.bot != BotState::Ordinary {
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
                    this.queue_task = None;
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
        self.persist(cx);
        let key = SessionKey::new(&self.api);
        if !self.entries.needs_retention() && self.steer_task.is_none() {
            cx.default_global::<Pending>().retained.remove(&key);
            return;
        }
        let entity = cx.entity();
        cx.default_global::<Pending>().retained.insert(key, entity);
        if self.paused || !self.bot.writable() {
            return;
        }
        while let Some(prompt) = self.next_prompt(cx) {
            self.send(prompt, cx);
        }
    }

    fn send(&mut self, prompt: Prompt, cx: &mut Context<Self>) {
        let api = self.api.clone();
        let id = prompt.message_id.clone();
        let key = id.clone();
        let task = run(
            cx,
            async move { api.send(&prompt).await },
            move |this, result, cx| {
                if !this.active() {
                    return;
                }
                this.requests.remove(&id);
                let steer_declined = this.entries.finish(&id, result.map_err(|e| e.to_string()));
                let error =
                    steer_declined.then(|| "Couldn’t steer this turn. Message queued.".into());
                cx.emit(Finished { error });
                this.drain(cx);
            },
        );
        self.requests.insert(key, task);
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
