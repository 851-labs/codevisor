use super::{Content, Desk, Session};
use desktop_chat::ChatPane;
use gpui::{App, Context, Entity, EntityId, Global, WeakEntity};
use std::{collections::HashMap, time::Instant};

const LIMIT: usize = 12;

#[derive(Clone)]
struct Candidate {
    desk: WeakEntity<Desk>,
    pane: String,
    since: Instant,
}

#[derive(Default)]
struct Pool {
    eligible: HashMap<EntityId, Candidate>,
    scheduled: bool,
}
impl Global for Pool {}

pub(super) fn watch(id: &str, chat: &Entity<ChatPane>, cx: &mut Context<Desk>) {
    let key = chat.entity_id();
    let pane = id.to_owned();
    let mut previous = None;
    cx.observe(chat, move |_, chat, cx| {
        let since = chat.read(cx).idle_since(cx);
        if previous == since {
            return;
        }
        previous = since;
        let Some(since) = since else {
            cx.default_global::<Pool>().eligible.remove(&key);
            return;
        };
        let entry = Candidate {
            desk: cx.weak_entity(),
            pane: pane.clone(),
            since,
        };
        cx.default_global::<Pool>().eligible.insert(key, entry);
        schedule(cx);
    })
    .detach();
    chat.update(cx, |_, cx| {
        cx.on_release(move |_, cx| {
            if cx.has_global::<Pool>() {
                cx.global_mut::<Pool>().eligible.remove(&key);
            }
        })
        .detach();
    });
}

pub(in crate::desk) fn schedule(cx: &mut App) {
    let pool = cx.default_global::<Pool>();
    if pool.scheduled || pool.eligible.len() <= LIMIT {
        return;
    }
    pool.scheduled = true;
    cx.defer(trim);
}

fn quiet(session: &Session) -> bool {
    !session.is_archived
        && !session.action_required
        && !session.pending_plan_approval
        && !session.talking_to_agent
        && matches!(session.sidebar_state.as_str(), "idle" | "unread" | "")
}

impl Candidate {
    fn valid(&self, key: EntityId, desk: &Desk, cx: &App) -> bool {
        let Some(Content::Chat(id, chat)) = desk.views.get(&self.pane) else {
            return false;
        };
        if key != chat.entity_id() || desk.offline.is_some() || desk.loading {
            return false;
        }
        let view = chat.read(cx);
        if view.idle_since(cx) != Some(self.since) {
            return false;
        }
        desk.session_on(view.connection_id(), id, cx)
            .is_some_and(|(_, session)| quiet(&session))
    }
}

fn trim(cx: &mut App) {
    cx.global_mut::<Pool>().scheduled = false;
    let excess = oldest(
        cx.global::<Pool>()
            .eligible
            .iter()
            .filter_map(|(&key, candidate)| {
                let desk = candidate.desk.upgrade()?;
                candidate
                    .valid(key, desk.read(cx), cx)
                    .then_some((candidate.since, key))
            })
            .collect(),
    );
    for key in excess {
        let Some(candidate) = cx.global::<Pool>().eligible.get(&key).cloned() else {
            continue;
        };
        let _ = candidate.desk.update(cx, |desk, cx| {
            if !candidate.valid(key, desk, cx) {
                return;
            }
            let Some(content) = desk.views.get_mut(&candidate.pane) else {
                return;
            };
            let Content::Chat(id, chat) = content else {
                return;
            };
            *content = Content::DormantChat(id.clone(), chat.read(cx).connection_id());
            cx.global_mut::<Pool>().eligible.remove(&key);
        });
    }
}

fn oldest<K: Ord>(mut idle: Vec<(Instant, K)>) -> impl Iterator<Item = K> {
    idle.sort_unstable();
    let count = idle.len().saturating_sub(LIMIT);
    idle.into_iter().take(count).map(|(_, key)| key)
}

#[cfg(test)]
mod tests;
