use crate::media::valid_id;
use anyhow::{Result, ensure};
use desktop_core::{Client, segment};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::time::Duration;

const PAGE_SIZE: usize = 50;
const READ_TIMEOUT: Duration = Duration::from_secs(30);
const VOICE_ASSISTANT: &str = "5ca11ed0-0000-4000-8000-000000000001";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Participant {
    pub agent_id: String,
    pub bot_id: Option<String>,
    pub machine_id: Option<String>,
    pub harness_id: Option<String>,
    pub name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Message {
    pub id: String,
    pub thread_id: String,
    pub sequence: u64,
    pub from: Participant,
    pub text: String,
    pub created_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Messages {
    pub messages: Vec<Message>,
    pub has_more: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Bot {
    pub id: String,
    pub session_id: String,
    pub server_id: String,
    pub name: String,
    pub mascot: Option<Mascot>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Mascot {
    color: String,
    hat: String,
    hat_color: Option<String>,
    eyewear: String,
    eyewear_color: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Thread {
    thread_id: String,
    participants: Vec<Participant>,
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) struct Details {
    pub(super) id: String,
    pub(super) bot: Bot,
    pub(super) peer: Participant,
    pub(super) peer_bot: Option<Bot>,
}

pub(crate) fn is_voice(bot_id: Option<&str>, agent_id: Option<&str>) -> bool {
    bot_id.is_none() && agent_id.is_some_and(|id| id.eq_ignore_ascii_case(VOICE_ASSISTANT))
}

impl Participant {
    pub fn voice(&self) -> bool {
        is_voice(self.bot_id.as_deref(), Some(&self.agent_id))
    }

    fn belongs_to(&self, bot: &Bot) -> bool {
        self.machine_id
            .as_deref()
            .is_none_or(|machine| machine == bot.server_id)
            && self
                .bot_id
                .as_ref()
                .is_some_and(|id| id.eq_ignore_ascii_case(&bot.id))
            && self.agent_id.eq_ignore_ascii_case(&bot.session_id)
    }

    fn same_party(&self, other: &Self) -> bool {
        self.agent_id.eq_ignore_ascii_case(&other.agent_id)
            && self.bot_id == other.bot_id
            && self.machine_id == other.machine_id
    }
}

impl Details {
    pub(super) fn same_thread(&self, other: &Self) -> bool {
        self.id == other.id
            && self.bot.server_id == other.bot.server_id
            && self.bot.id == other.bot.id
            && self.bot.session_id == other.bot.session_id
            && self.peer.same_party(&other.peer)
    }

    pub(super) async fn resolve(client: &Client, session: &str, id: &str) -> Result<Option<Self>> {
        ensure!(valid_id(id), "Invalid thread");
        let bots: Vec<Bot> = read(client, "/v1/bots").await?;
        let mut owners = bots
            .iter()
            .filter(|bot| bot.session_id.eq_ignore_ascii_case(session));
        let Some(bot) = owners.next() else {
            return Ok(None);
        };
        if owners.next().is_some()
            || !valid_id(&bot.id)
            || client.verified_server_id() != Some(&bot.server_id)
        {
            return Ok(None);
        }
        let path = format!("/v1/bots/{}/threads", segment(&bot.id));
        let threads: Vec<Thread> = read(client, &path).await?;
        let mut matches = threads.into_iter().filter(|thread| thread.thread_id == id);
        let Some(thread) = matches.next() else {
            return Ok(None);
        };
        if matches.next().is_some() {
            return Ok(None);
        }
        Ok(Self::verified(bot, &bots, thread).ok())
    }

    pub(super) fn verified(bot: &Bot, bots: &[Bot], thread: Thread) -> Result<Self> {
        let [first, second] = thread.participants.as_slice() else {
            anyhow::bail!("Invalid thread participants");
        };
        let peer = match (first.belongs_to(bot), second.belongs_to(bot)) {
            (true, false) => second,
            (false, true) => first,
            _ => anyhow::bail!("Thread does not belong to this bot"),
        };
        let peer_bot = bots
            .iter()
            .find(|other| peer.belongs_to(other) && other.server_id == bot.server_id);
        Ok(Self {
            id: thread.thread_id,
            bot: bot.clone(),
            peer: peer.clone(),
            peer_bot: peer_bot.cloned(),
        })
    }

    pub(super) fn accepts(&self, message: &Message) -> bool {
        message.thread_id == self.id
            && message.sequence > 0
            && !message.id.is_empty()
            && (message.from.belongs_to(&self.bot) || message.from.same_party(&self.peer))
    }

    pub(super) async fn messages(&self, client: &Client, before: Option<u64>) -> Result<Messages> {
        let mut path = format!(
            "/v1/threads/{}/messages?limit={PAGE_SIZE}",
            segment(&self.id)
        );
        if let Some(sequence) = before {
            path.push_str(&format!("&before={sequence}"));
        }
        read(client, &path).await
    }
}

async fn read<T: DeserializeOwned>(client: &Client, path: &str) -> Result<T> {
    tokio::time::timeout(READ_TIMEOUT, client.get(path)).await?
}
