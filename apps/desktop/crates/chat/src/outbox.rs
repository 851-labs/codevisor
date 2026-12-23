use crate::{
    ChatPane,
    action::{Prompt, SessionApi},
    attachments::Chip,
    session::Detail,
};
use desktop_ui::run;
use gpui::{AppContext, Context, Entity, EventEmitter, Global, Window};
use std::collections::{HashMap, VecDeque};

pub(crate) struct Outgoing {
    pub prompt: Prompt,
    pub files: Vec<Entity<Chip>>,
    pub state: Status,
}

pub(crate) enum Status {
    Waiting,
    Sending,
    Failed(String),
}

#[derive(Default)]
struct Pending(HashMap<(String, String), Entity<Outbox>>);
impl Global for Pending {}

pub(crate) struct Outbox {
    api: SessionApi,
    pub entries: VecDeque<Outgoing>,
    paused: bool,
}

struct Finished {
    steer_declined: bool,
}
impl EventEmitter<Finished> for Outbox {}

impl Outbox {
    fn key(api: &SessionApi) -> (String, String) {
        (api.client.base_url().to_owned(), api.path.clone())
    }

    pub fn attach(api: &SessionApi, window: &Window, cx: &mut Context<ChatPane>) -> Entity<Self> {
        let existing = cx
            .default_global::<Pending>()
            .0
            .get(&Self::key(api))
            .cloned();
        let outbox = existing.unwrap_or_else(|| {
            cx.new(|_| Self {
                api: api.clone(),
                entries: VecDeque::new(),
                paused: false,
            })
        });
        cx.subscribe_in(&outbox, window, |pane, _, event: &Finished, window, cx| {
            if event.steer_declined {
                pane.error = Some("Couldn’t steer this turn. Message queued.".into());
            }
            pane.changed(window, cx);
            cx.notify();
        })
        .detach();
        cx.observe(&outbox, |_, _, cx| cx.notify()).detach();
        outbox
    }

    pub fn push(&mut self, prompt: Prompt, files: Vec<Entity<Chip>>, cx: &mut Context<Self>) {
        if self.entries.is_empty() {
            let entity = cx.entity();
            cx.default_global::<Pending>()
                .0
                .insert(Self::key(&self.api), entity);
        }
        for chip in &files {
            if chip.read(cx).attachment().is_none() {
                cx.observe(chip, |this, _, cx| this.drain(cx)).detach();
            }
        }
        self.entries.push_back(Outgoing {
            prompt,
            files,
            state: Status::Waiting,
        });
        self.drain(cx);
    }

    pub fn reconcile(&mut self, detail: &Detail, cx: &mut Context<Self>) {
        self.paused = detail.update_gate.is_some();
        if self.entries.is_empty() {
            return;
        }
        self.entries.retain(|q| {
            !matches!(q.state, Status::Failed(_)) || !detail.received(&q.prompt.message_id)
        });
        self.drain(cx);
    }

    pub fn discard(&mut self, id: &str, cx: &mut Context<Self>) {
        self.entries
            .retain(|q| q.prompt.message_id != id || !matches!(q.state, Status::Failed(_)));
        self.drain(cx);
    }

    pub fn retry(&mut self, cx: &mut Context<Self>) {
        if let Some(entry) = self.entries.front_mut()
            && matches!(entry.state, Status::Failed(_))
        {
            for file in &entry.files {
                if file.read(cx).error().is_some() {
                    file.update(cx, |chip, cx| chip.start(self.api.client.clone(), cx));
                }
            }
            entry.state = Status::Waiting;
            self.drain(cx);
        }
    }

    fn drain(&mut self, cx: &mut Context<Self>) {
        cx.notify();
        let Some(entry) = self.entries.front_mut() else {
            let key = Self::key(&self.api);
            let id = cx.entity_id();
            let active = &mut cx.default_global::<Pending>().0;
            if active.get(&key).is_some_and(|e| e.entity_id() == id) {
                active.remove(&key);
            }
            return;
        };
        if self.paused || !matches!(entry.state, Status::Waiting) {
            return;
        }
        if let Some(error) = entry.files.iter().find_map(|f| f.read(cx).error()) {
            entry.state = Status::Failed(error.to_owned());
            return;
        }
        let Some(refs) = entry
            .files
            .iter()
            .map(|f| f.read(cx).attachment().cloned())
            .collect::<Option<_>>()
        else {
            return;
        };
        entry.prompt.attachments = refs;
        entry.state = Status::Sending;
        let api = self.api.clone();
        let prompt = entry.prompt.clone();
        run(
            cx,
            async move { api.send(&prompt).await },
            |this, result, cx| {
                let mut steer_declined = false;
                match result {
                    Ok(receipt) => {
                        steer_declined = receipt.steer_declined;
                        this.entries.pop_front();
                    }
                    Err(error) => {
                        if let Some(entry) = this.entries.front_mut() {
                            entry.state = Status::Failed(error.to_string());
                        }
                    }
                }
                cx.emit(Finished { steer_declined });
                this.drain(cx);
            },
        )
        .detach();
    }
}
