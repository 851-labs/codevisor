mod artwork;
mod countdown;
#[cfg(test)]
mod tests;
mod view;

use super::{Inspector, Tab, clients::Scope};
use chrono::{DateTime, Utc};
use countdown::Countdown;
use desktop_core::segment;
use desktop_ui::run;
use gpui::{Context, Task};
use serde::{Deserialize, Deserializer};

const ENDPOINT: &str = "/v1/plugins/events/subscriptions";
const REQUEST: &str = "Automations";

#[derive(Default)]
pub(super) struct Automations {
    events: Vec<Automation>,
    open: Option<String>,
    removal: Option<Removal>,
    clock: Option<(DateTime<Utc>, Task<()>)>,
}

enum Removal {
    Confirm(String),
    Pending(String),
    Failed(String),
}

#[derive(Deserialize)]
struct Subscriptions {
    subscriptions: Vec<Automation>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Automation {
    id: String,
    session_id: String,
    plugin: String,
    plugin_name: String,
    symbol_name: Option<String>,
    event: String,
    event_title: Option<String>,
    label: Option<String>,
    explained: String,
    note: Option<String>,
    #[serde(default, deserialize_with = "optional_date")]
    fires_at: Option<DateTime<Utc>>,
}

fn optional_date<'de, D: Deserializer<'de>>(de: D) -> Result<Option<DateTime<Utc>>, D::Error> {
    Ok(Option::<String>::deserialize(de)?.and_then(|s| s.parse().ok()))
}

impl Automation {
    fn title(&self) -> &str {
        self.label
            .as_deref()
            .or(self.event_title.as_deref())
            .unwrap_or(&self.event)
    }

    fn label(&self) -> String {
        format!("{} · {}", self.plugin_name, self.title())
    }

    fn schedule(&self) -> bool {
        self.plugin == "codevisor.clock"
    }

    fn countdown(&self, now: DateTime<Utc>) -> Option<Countdown> {
        self.fires_at.map(|due| Countdown::until(due, now))
    }
}

impl Automations {
    pub(super) fn hide(&mut self) {
        self.clock = None;
        self.close();
    }

    fn close(&mut self) {
        self.open = None;
        if !matches!(self.removal, Some(Removal::Pending(_))) {
            self.removal = None;
        }
    }

    fn replace(&mut self, session_id: &str, subscriptions: Subscriptions) {
        self.events = subscriptions
            .subscriptions
            .into_iter()
            .filter(|event| event.session_id.eq_ignore_ascii_case(session_id))
            .collect();
        if self
            .open
            .as_ref()
            .is_some_and(|id| !self.events.iter().any(|event| event.id == *id))
        {
            self.close();
        }
    }

    fn schedule_tick(&mut self, now: DateTime<Utc>, cx: &Context<Inspector>) {
        let next = self
            .events
            .iter()
            .filter_map(|event| event.fires_at)
            .filter_map(|due| Countdown::next_change(due, now))
            .min();
        if self.clock.as_ref().map(|(time, _)| *time) == next {
            return;
        }
        self.clock = next.map(|time| {
            let delay = (time - now).to_std().unwrap_or_default();
            let timer = cx.background_executor().timer(delay);
            let task = cx.spawn(async move |weak, cx| {
                timer.await;
                let _ = weak.update(cx, |inspector, cx| {
                    inspector.automations.clock = None;
                    cx.notify();
                });
            });
            (time, task)
        });
    }

    fn show(&mut self, id: &str, open: bool) {
        if open {
            self.close();
            self.open = Some(id.to_owned());
        } else if self.open.as_deref() == Some(id) {
            self.close();
        }
    }

    fn removed(&mut self, id: &str) {
        self.removal = None;
        self.events.retain(|event| event.id != id);
        self.show(id, false);
    }
}

#[derive(Deserialize)]
struct Unsubscribed {
    removed: bool,
}

impl Inspector {
    pub fn refresh_subscriptions(&mut self, session_id: &str, cx: &mut Context<Self>) {
        if self.tab != Tab::Info
            || !self
                .session_id
                .as_deref()
                .is_some_and(|id| id.eq_ignore_ascii_case(session_id))
        {
            return;
        }
        self.loading.remove(REQUEST);
        self.load_subscriptions(cx);
    }

    pub(super) fn load_subscriptions(&mut self, cx: &mut Context<Self>) {
        if self.clients.chat.is_runner() {
            return;
        }
        let Some(id) = self.session_id.clone() else {
            return;
        };
        let query = format!("{ENDPOINT}?sessionId={}", segment(&id));
        self.request(
            Scope::Chat,
            REQUEST,
            cx,
            move |client| async move { client.get::<Subscriptions>(&query).await },
            move |this, events, _| this.automations.replace(&id, events),
        );
    }

    fn remove_automation(&mut self, id: String, cx: &mut Context<Self>) {
        if !matches!(&self.automations.removal, Some(Removal::Confirm(current)) if current == &id) {
            return;
        }
        let path = format!("{ENDPOINT}/{}", segment(&id));
        let client = self.clients.chat.clone();
        self.automations.removal = Some(Removal::Pending(id.clone()));
        cx.notify();
        run(
            cx,
            async move { client.delete::<Unsubscribed>(&path).await },
            move |this, result, cx| {
                if matches!(result, Ok(Unsubscribed { removed: true })) {
                    this.automations.removed(&id);
                } else {
                    this.automations.removal = Some(Removal::Failed(id));
                }
                if let Some(session) = this.session_id.clone() {
                    this.refresh_subscriptions(&session, cx);
                }
            },
        )
        .detach();
    }
}
