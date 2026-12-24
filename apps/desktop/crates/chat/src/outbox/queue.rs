mod live;

use super::{BotState, ChatPane, Detail, Outbox, QueueSnapshot};
use crate::session::{Echoes, Queued, RunnerRead};
use desktop_ui::run;
use gpui::{Context, Entity, EventEmitter};

#[derive(Default)]
pub(super) struct QueueState {
    revision: u64,
    last_event: u64,
    visible: Option<VisibleQueue>,
}

struct VisibleQueue {
    cursor: u64,
    server: String,
    items: Vec<Queued>,
    source: Source,
}

#[derive(PartialEq, Eq)]
enum Source {
    Event,
    Read,
}

struct QueueChanged {
    revision: u64,
    reconcile: Option<QueueSnapshot>,
}
impl EventEmitter<QueueChanged> for Outbox {}

struct Earlier {
    cursor: u64,
    read: Option<RunnerRead>,
    echoes: Echoes,
}
impl EventEmitter<Earlier> for Outbox {}

pub(super) struct QueueRead {
    revision: u64,
    cursor: u64,
    server: String,
    was_empty: bool,
}

impl Outbox {
    pub(super) fn watch_queue(outbox: &Entity<Self>, cx: &mut Context<ChatPane>) {
        cx.subscribe(outbox, |pane, outbox, change: &QueueChanged, cx| {
            let Some(detail) = &mut pane.detail else {
                return;
            };
            let state = outbox.read(cx);
            if !state.copy_queue(change.revision, detail) {
                return;
            }
            if let Some(snapshot) = change.reconcile
                && state.reads.current(detail.read, detail.event_cursor)
            {
                outbox.update(cx, |this, cx| {
                    this.entries.reconcile(detail, snapshot);
                    this.drain(cx);
                });
            }
            cx.notify();
        })
        .detach();
        cx.subscribe(outbox, |pane, outbox, earlier: &Earlier, cx| {
            let Some(detail) = &mut pane.detail else {
                return;
            };
            outbox.update(cx, |this, cx| {
                if this.apply_earlier(detail, earlier) {
                    this.drain(cx);
                }
            });
        })
        .detach();
    }

    pub fn reconcile_queue(&mut self, detail: &Detail, cx: &mut Context<Self>) {
        if !self.active() || !self.reads.current(detail.read, detail.event_cursor) {
            return;
        }
        let newer = self.queue.visible.as_ref().is_some_and(|queue| {
            queue.server == detail.session.server_id && queue.cursor > detail.event_cursor
        });
        if newer {
            self.entries.reconcile_echoes(detail);
        } else {
            self.entries.reconcile(detail, QueueSnapshot::Ordinary);
        }
        if detail.runner {
            self.scan_earlier(detail, cx);
        } else {
            self.load_queue(detail, cx);
            if newer {
                self.publish_queue(None, cx);
            }
        }
        self.drain(cx);
    }

    pub(super) fn reset_queue(&mut self) {
        self.invalidate_queue();
        self.earlier_task = None;
        self.queue.last_event = 0;
    }

    pub(super) fn invalidate_queue(&mut self) {
        self.queue.revision += 1;
        self.queue.visible = None;
        self.queue_task = None;
        self.empty_queue_at = None;
    }

    pub(super) fn publish_queue(&self, reconcile: Option<QueueSnapshot>, cx: &mut Context<Self>) {
        cx.emit(QueueChanged {
            revision: self.queue.revision,
            reconcile,
        });
    }

    fn copy_queue(&self, revision: u64, detail: &mut Detail) -> bool {
        let Some(queue) = &self.queue.visible else {
            return false;
        };
        if self.bot != BotState::Ordinary
            || !self.active()
            || revision != self.queue.revision
            || detail.runner
            || detail.read.is_some()
            || !detail.belongs_to(&self.api.session)
            || detail.session.server_id != queue.server
            || detail.event_cursor > self.reads.cursor().unwrap_or_default().max(queue.cursor)
        {
            return false;
        }
        if queue.source == Source::Event {
            detail.invalidate_summary();
        }
        detail.prompt_queue.clone_from(&queue.items);
        true
    }

    pub(super) fn load_queue(&mut self, detail: &Detail, cx: &mut Context<Self>) {
        self.scan_earlier(detail, cx);
        let request = self.begin_queue_read(detail);
        let api = self.api.clone();
        self.queue_task = Some(run(
            cx,
            async move { api.visible_queue().await },
            move |this, result, cx| {
                if this.finish_queue_read(request, result.ok()) {
                    this.publish_queue(Some(QueueSnapshot::Visible), cx);
                }
            },
        ));
    }

    pub(super) fn begin_queue_read(&mut self, detail: &Detail) -> QueueRead {
        self.queue.revision += 1;
        self.empty_queue_at = None;
        self.queue.visible.take_if(|queue| {
            queue.cursor <= detail.event_cursor || queue.server != detail.session.server_id
        });
        QueueRead {
            revision: self.queue.revision,
            cursor: detail.event_cursor,
            server: detail.session.server_id.clone(),
            was_empty: detail.prompt_queue.is_empty() && self.delivery_idle(),
        }
    }

    pub(super) fn finish_queue_read(
        &mut self,
        request: QueueRead,
        items: Option<Vec<Queued>>,
    ) -> bool {
        if self.queue.revision != request.revision
            || !self.active()
            || self.bot != BotState::Ordinary
            || !self.reads.current(None, request.cursor)
        {
            return false;
        }
        self.queue_task = None;
        let Some(items) = items else {
            self.queue.visible = None;
            return false;
        };
        self.empty_queue_at = (request.was_empty
            && self.delivery_idle()
            && items.is_empty()
            && self.queue.last_event <= request.cursor)
            .then_some(request.cursor);
        self.queue.visible = Some(VisibleQueue {
            server: request.server,
            cursor: request.cursor.max(self.queue.last_event),
            items,
            source: Source::Read,
        });
        true
    }

    fn earlier_read(
        &mut self,
        detail: &Detail,
    ) -> Option<impl Future<Output = anyhow::Result<Echoes>> + Send + use<>> {
        let gap = if self.entries.is_empty() {
            Ok(None)
        } else {
            detail.gap(self.next_sequence)
        };
        let gap = match gap {
            Ok(Some(gap)) => gap,
            Ok(None) => {
                self.next_sequence = detail.next_sequence();
                return None;
            }
            Err(_) => return None,
        };
        let api = self.api.clone();
        Some(async move { gap.read(&api).await })
    }

    fn apply_earlier(&mut self, detail: &mut Detail, earlier: &Earlier) -> bool {
        if self.bot != BotState::Ordinary
            || !self.active()
            || !self.reads.current(earlier.read, earlier.cursor)
            || detail.event_cursor != earlier.cursor
            || detail.read != earlier.read
            || !detail.belongs_to(&self.api.session)
        {
            return false;
        }
        detail.earlier_echoes.clone_from(&earlier.echoes);
        self.next_sequence = detail.next_sequence();
        self.entries.reconcile_echoes(detail);
        self.queue.visible.take_if(|queue| queue.has_echo(detail));
        true
    }

    fn scan_earlier(&mut self, detail: &Detail, cx: &mut Context<Self>) {
        self.earlier_task = None;
        let Some(request) = self.earlier_read(detail) else {
            return;
        };
        let cursor = detail.event_cursor;
        let read = detail.read;
        self.earlier_task = Some(run(cx, request, move |this, result, cx| {
            if !this.reads.current(read, cursor) {
                return;
            }
            this.earlier_task = None;
            if this.active()
                && let Ok(echoes) = result
            {
                cx.emit(Earlier {
                    cursor,
                    read,
                    echoes,
                });
            }
        }));
    }
}

impl VisibleQueue {
    fn has_echo(&self, detail: &Detail) -> bool {
        self.items
            .iter()
            .any(|item| detail.echoed(&item.id, item.attribution.as_ref()))
    }
}
