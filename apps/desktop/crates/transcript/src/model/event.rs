use crate::api::Item;
use regex::Regex;
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock},
};

static BLOCK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)<codevisor-event\b([^>]*)>(.*?)</codevisor-event>").unwrap());
static ATTRIBUTE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"([A-Za-z][\w-]*)="([^"]*)""#).unwrap());

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct EventMarker {
    pub events: Vec<Arc<Event>>,
    pub thread_id: Option<String>,
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) struct Event {
    pub kind: Kind,
    attributes: HashMap<String, String>,
    body: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Kind {
    Plugin,
    ThreadMessage,
    AgentMessage,
    TurnEnded,
    Waiting,
    Errored,
    JobFinished,
    TaskFinished,
    Restarted,
    UsageLimitReset,
    Answered,
    BotCreated,
    Bookkeeping,
}

impl Kind {
    fn parse(name: &str) -> Self {
        match name {
            "plugin.event" => Self::Plugin,
            "thread.message" => Self::ThreadMessage,
            "session.message" => Self::AgentMessage,
            "session.turn_ended" => Self::TurnEnded,
            "session.waiting_for_user" => Self::Waiting,
            "session.errored" => Self::Errored,
            "execution.job_finished" => Self::JobFinished,
            "exec.task_finished" | "harness.task_finished" => Self::TaskFinished,
            "session.restarted" => Self::Restarted,
            "session.usage_limit_reset" => Self::UsageLimitReset,
            "question.answered" => Self::Answered,
            "bot.created" => Self::BotCreated,
            _ => Self::Bookkeeping,
        }
    }

    fn shown_in_bot(self) -> bool {
        !matches!(
            self,
            Self::Bookkeeping | Self::TurnEnded | Self::Waiting | Self::Errored
        )
    }
}

impl Event {
    fn parse(header: &str, body: &str) -> Self {
        let mut attributes = ATTRIBUTE
            .captures_iter(header)
            .map(|capture| {
                let value = capture[2]
                    .replace("&quot;", "\"")
                    .replace("&lt;", "<")
                    .replace("&amp;", "&");
                (capture[1].to_owned(), value)
            })
            .collect::<HashMap<_, _>>();
        let kind = Kind::parse(&attributes.remove("type").unwrap_or_default());
        Self {
            kind,
            attributes,
            body: body.trim().replace("<\\/", "</"),
        }
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.attributes.get(key).map(String::as_str)
    }

    fn thread_id(&self) -> Option<&str> {
        if self.kind != Kind::ThreadMessage {
            return None;
        }
        self.get("threadId").filter(|id| !id.is_empty())
    }
}

impl EventMarker {
    pub fn from_item(item: &Item) -> Option<Self> {
        if item.role != "user" || item.origin.as_deref() == Some("fork") {
            return None;
        }
        if item.origin.as_deref() != Some("event") {
            let sender = item.sent_by_agent_id.as_ref()?;
            let mut attributes = HashMap::from([("from".to_owned(), sender.clone())]);
            if let Some(machine) = &item.sent_by_agent_machine_id {
                attributes.insert("fromMachineId".into(), machine.clone());
            }
            let event = Event {
                kind: Kind::AgentMessage,
                attributes,
                body: item.text.clone(),
            };
            return Some(Self::new(vec![Arc::new(event)]));
        }
        let mut events: Vec<_> = BLOCK
            .captures_iter(&item.text)
            .map(|capture| Arc::new(Event::parse(&capture[1], &capture[2])))
            .collect();
        if events.is_empty() {
            events.push(Arc::new(Event {
                kind: Kind::Bookkeeping,
                attributes: HashMap::new(),
                body: item.text.trim().to_owned(),
            }));
        }
        Some(Self::new(events))
    }

    fn new(events: Vec<Arc<Event>>) -> Self {
        let thread_id = events
            .first()
            .and_then(|event| event.thread_id())
            .filter(|id| events.iter().all(|event| event.thread_id() == Some(*id)))
            .map(str::to_owned);
        Self { events, thread_id }
    }

    pub(crate) fn visible_in_bot(&self) -> bool {
        self.events.iter().any(|event| event.kind.shown_in_bot())
    }

    pub fn for_bot(self: &Arc<Self>) -> Option<Arc<Self>> {
        if self.events.iter().all(|event| event.kind.shown_in_bot()) {
            return Some(self.clone());
        }
        let events: Vec<_> = self
            .events
            .iter()
            .filter(|event| event.kind.shown_in_bot())
            .cloned()
            .collect();
        (!events.is_empty()).then(|| Arc::new(Self::new(events)))
    }

    pub fn body(&self) -> String {
        self.events
            .iter()
            .map(|event| event.body.as_str())
            .collect::<Vec<_>>()
            .join("\n\n")
    }
}
