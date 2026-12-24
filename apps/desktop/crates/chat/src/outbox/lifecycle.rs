use super::{Outbox, Pending, Persistence};
use crate::{BotState, ChatPane, action::SessionApi, attachments::Chip, retention};
use desktop_core::ConnectionId;
use gpui::{App, Context, Task, WeakEntity};

pub fn reset_outboxes(cx: &mut App) {
    retire(None, cx);
}

pub fn disconnect_outboxes(connection: ConnectionId, cx: &mut App) {
    retire(Some(connection), cx);
}

impl ChatPane {
    pub(crate) fn track_action(&self, task: Task<()>, cx: &mut App) {
        if self.outbox.read(cx).active() {
            let actions = &mut cx.default_global::<Pending>().actions;
            actions.retain(|(_, task)| !task.is_ready());
            actions.push((self.connection_id(), task));
        }
    }
}

pub(super) fn retire_replaced(machine: &str, api: &SessionApi, cx: &mut App) {
    let prior = cx
        .default_global::<Pending>()
        .open
        .values()
        .filter_map(WeakEntity::upgrade)
        .collect::<Vec<_>>();
    for entity in prior {
        let outbox = entity.read(cx);
        let connection = outbox.api.client.connection_id();
        if connection != api.client.connection_id() && outbox.bound_to(machine, &api.session) {
            disconnect_outboxes(connection, cx);
        }
    }
}

pub(crate) fn track_upload(connection: ConnectionId, cx: &mut Context<Chip>) {
    let file = cx.weak_entity();
    let id = cx.entity_id();
    let pending = cx.default_global::<Pending>();
    pending
        .uploads
        .retain(|_, (_, old)| old.upgrade().is_some());
    pending.uploads.insert(id, (connection, file));
}

fn retire(connection: Option<ConnectionId>, cx: &mut App) {
    let matches = |id| connection.is_none_or(|target| id == target);
    let pending = cx.default_global::<Pending>();
    let mut sessions = Vec::new();
    pending
        .actions
        .retain(|(id, task)| !matches(*id) && !task.is_ready());
    pending.open.retain(|key, weak| {
        if matches(key.connection()) {
            sessions.extend(weak.upgrade());
            return false;
        }
        true
    });
    pending.retained.retain(|key, _| !matches(key.connection()));
    let mut uploads = Vec::new();
    pending.uploads.retain(|_, (id, weak)| {
        if matches(*id) {
            uploads.extend(weak.upgrade());
            return false;
        }
        true
    });
    retention::retire(connection, cx);
    for session in sessions {
        session.update(cx, |outbox, cx| {
            outbox.invalidate();
            cx.notify();
        });
    }
    for upload in uploads {
        upload.update(cx, |chip, _| chip.cancel());
    }
}

impl Outbox {
    pub(super) fn invalidate(&mut self) {
        self.persistence = Persistence::Revoked;
        self.bot = BotState::Loading;
        self.entries = Default::default();
        self.requests.clear();
        self.progress.clear();
        self.echo_checks.clear();
        self.reset_queue();
        self.steer_task = None;
        self.update_task = None;
    }
}
