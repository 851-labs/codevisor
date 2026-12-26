use super::{Api, Mirror, OpenSubagent, Request, Session, Update};
use crate::{TranscriptPane, bot_history, bot_thread};
use anyhow::Result;
use async_channel::{Receiver, Sender};
use desktop_core::Client;
use gpui::{Context, Task};

pub(crate) enum Source {
    Chat { capture: bool },
    BotConversation { capture: bool },
    Subagent(OpenSubagent),
    BotThread(String, Option<Box<bot_thread::Saved>>),
}

pub(crate) struct Subscription {
    pub requests: Sender<Request>,
    _stream: Task<()>,
    _inbox: Task<()>,
}

impl Source {
    pub fn subscribe(
        self,
        client: &Client,
        session: &str,
        cx: &mut Context<TranscriptPane>,
    ) -> Subscription {
        let (requests, rx) = async_channel::unbounded();
        let (tx, inbox) = async_channel::bounded(8);
        let feed = self.run(client.clone(), session.into(), rx, tx);
        let stream = desktop_ui::run(cx, feed, |pane, result, _| {
            if let Err(error) = result {
                pane.connection = Some(error.to_string());
            }
        });
        let inbox = cx.spawn(async move |weak, cx| {
            while let Ok(update) = inbox.recv().await {
                if weak
                    .update(cx, |pane, cx| pane.receive(update, cx))
                    .is_err()
                {
                    break;
                }
            }
        });
        Subscription {
            requests,
            _stream: stream,
            _inbox: inbox,
        }
    }

    async fn run(
        self,
        client: Client,
        session: String,
        rx: Receiver<Request>,
        tx: Sender<Update>,
    ) -> Result<()> {
        let mut state = Session::default();
        match self {
            Self::Chat { capture } => {
                if !client.is_runner() {
                    state.chat_connection = Some(client.connection_id());
                    state.capture = capture;
                }
            }
            Self::BotConversation { capture } => {
                state.bot = Some(bot_history::Log::default());
                state.capture = capture && !client.is_runner();
            }
            Self::Subagent(agent) => state.mirror = Some(Mirror::new(agent)),
            Self::BotThread(id, saved) => {
                return bot_thread::run(client, session, id, saved, rx, tx).await;
            }
        }
        let api = Api::new(client, &session, state.mirror.is_some());
        super::run(api, rx, tx, state).await
    }
}
