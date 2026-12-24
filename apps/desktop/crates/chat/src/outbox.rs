mod bot;
mod delivery;
#[cfg(test)]
mod tests;

use crate::{
    BotState, ChatPane,
    action::{Effect, Prompt, SessionApi, SteerAction},
    attachments::Chip,
    retention::SessionKey,
    session::{Detail, Echoes, Queued},
};
use delivery::{Attempt, Deliveries, QueueSnapshot};
pub(crate) use delivery::{Message, Notice};
use desktop_core::ConnectionId;
use desktop_ui::run;
use gpui::{
    App, AppContext, Context, Entity, EventEmitter, Global, ScrollHandle, Task, WeakEntity, Window,
};
use std::collections::HashMap;

#[derive(Default)]
struct Pending {
    open: HashMap<SessionKey, WeakEntity<Outbox>>,
    retained: HashMap<SessionKey, Entity<Outbox>>,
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
    pub steer_busy: bool,
    paused: bool,
    cursor: Option<u64>,
    next_sequence: u64,
    queue_task: Option<Task<()>>,
}

struct Finished {
    error: Option<String>,
}
impl EventEmitter<Finished> for Outbox {}

struct VisibleQueue {
    cursor: u64,
    items: Option<Vec<Queued>>,
    earlier: Option<Echoes>,
}
impl EventEmitter<VisibleQueue> for Outbox {}

impl Outbox {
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
            let entity = cx.new(|_| Self {
                api: api.clone(),
                bot: BotState::Loading,
                entries: Deliveries::default(),
                scroll: ScrollHandle::new(),
                steer_busy: false,
                paused: false,
                cursor: None,
                next_sequence: 0,
                queue_task: None,
            });
            let pending = cx.default_global::<Pending>();
            pending.open.retain(|_, old| old.upgrade().is_some());
            pending.open.insert(key, entity.downgrade());
            entity
        });
        cx.subscribe(&outbox, |pane, outbox, queue: &VisibleQueue, cx| {
            if outbox.read(cx).bot != BotState::Ordinary {
                return;
            }
            let Some(detail) = pane
                .detail
                .as_mut()
                .filter(|d| d.event_cursor == queue.cursor)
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
        cx.subscribe_in(&outbox, window, |pane, _, event: &Finished, window, cx| {
            if let Some(error) = &event.error {
                pane.error = Some(error.clone());
            }
            pane.changed(window, cx);
            cx.notify();
        })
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
        if self.bot == state {
            return;
        }
        self.bot = state;
        if state != BotState::Ordinary {
            self.queue_task = None;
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
            if chip.read(cx).attachment().is_none() {
                cx.observe(chip, |this, _, cx| this.drain(cx)).detach();
            }
        }
        self.entries.push(prompt, files);
        if bot {
            self.schedule_progress(cx);
        }
        self.scroll.scroll_to_bottom();
        self.drain(cx);
    }

    pub fn reconcile(&mut self, detail: &Detail, cx: &mut Context<Self>) {
        if !self.api.session.eq_ignore_ascii_case(&detail.session.id)
            || self.cursor.is_some_and(|c| c > detail.event_cursor)
        {
            return;
        }
        self.cursor = Some(detail.event_cursor);
        self.paused = detail.update_gate.is_some();
        if self.bot == BotState::Ordinary {
            self.reconcile_queue(detail, cx);
        }
        self.drain(cx);
    }

    pub fn reconcile_queue(&mut self, detail: &Detail, cx: &mut Context<Self>) {
        if self.cursor == Some(detail.event_cursor) {
            self.entries.reconcile(detail, QueueSnapshot::Ordinary);
            self.load_queue(detail, cx);
        }
    }

    fn load_queue(&mut self, detail: &Detail, cx: &mut Context<Self>) {
        let api = self.api.clone();
        let cursor = detail.event_cursor;
        let gap = (!self.entries.is_empty())
            .then(|| detail.gap(self.next_sequence))
            .flatten();
        if gap.is_none() {
            self.next_sequence = detail.next_sequence();
        }
        self.queue_task = Some(run(
            cx,
            async move {
                let items = api.visible_queue().await.ok();
                let earlier = match gap {
                    Some(gap) => gap.read(&api).await.ok(),
                    None => None,
                };
                Ok(VisibleQueue {
                    cursor,
                    items,
                    earlier,
                })
            },
            move |this, result, cx| {
                this.queue_task = None;
                if let Ok(queue) = result
                    && (queue.items.is_some() || queue.earlier.is_some())
                {
                    cx.emit(queue);
                }
            },
        ));
    }

    pub fn steer(&mut self, id: &str, action: SteerAction, cx: &mut Context<Self>) {
        if self.steer_busy || self.bot != BotState::Ordinary {
            return;
        }
        let Some(id) = self.entries.waiting_on_tool(id) else {
            return;
        };
        self.steer_busy = true;
        let api = self.api.clone();
        let id = id.to_owned();
        run(
            cx,
            async move { api.steer(id, action).await },
            |this, result, cx| {
                this.steer_busy = false;
                if let Ok(Effect::Removed(id)) = &result {
                    this.queue_task = None;
                    this.entries.withdraw(id);
                }
                cx.emit(Finished {
                    error: result.err().map(|e| e.to_string()),
                });
                this.drain(cx);
            },
        )
        .detach();
        cx.notify();
    }

    pub fn discard(&mut self, id: &str, cx: &mut Context<Self>) {
        self.entries.discard(id);
        self.drain(cx);
    }

    pub fn retry(&mut self, id: &str, cx: &mut Context<Self>) {
        if !self.bot.writable() {
            return;
        }
        let Some(entry) = self.entries.retry(id) else {
            return;
        };
        let mut uploading = false;
        for file in &entry.files {
            if file.read(cx).error().is_some() {
                file.update(cx, |chip, cx| chip.start(self.api.client.clone(), cx));
                uploading = true;
            }
        }
        if entry.delivery().is_bot() {
            entry.state = Attempt::Waiting;
            self.schedule_progress(cx);
            self.drain(cx);
            return;
        }
        if uploading {
            entry.state = Attempt::Waiting;
            self.drain(cx);
            return;
        }
        let api = self.api.clone();
        let id = id.to_owned();
        let from = self.next_sequence;
        run(
            cx,
            async move { api.delivery_snapshot(from).await },
            move |this, result, cx| {
                if let Ok(detail) = &result
                    && this.cursor.is_none_or(|c| c <= detail.event_cursor)
                {
                    this.paused = detail.update_gate.is_some();
                }
                this.entries.checked(
                    &id,
                    this.cursor,
                    result.as_ref().map_err(ToString::to_string),
                );
                cx.emit(Finished { error: None });
                this.drain(cx);
            },
        )
        .detach();
        cx.notify();
    }

    fn drain(&mut self, cx: &mut Context<Self>) {
        cx.notify();
        if self.bot == BotState::Archived {
            self.entries.archived();
        }
        let key = SessionKey::new(&self.api);
        if !self.entries.needs_retention() && !self.steer_busy {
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

    fn send(&self, prompt: Prompt, cx: &mut Context<Self>) {
        let api = self.api.clone();
        let id = prompt.message_id.clone();
        run(
            cx,
            async move { api.send(&prompt).await },
            move |this, result, cx| {
                let steer_declined = this.entries.finish(&id, result.map_err(|e| e.to_string()));
                let error =
                    steer_declined.then(|| "Couldn’t steer this turn. Message queued.".into());
                cx.emit(Finished { error });
                this.drain(cx);
            },
        )
        .detach();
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
