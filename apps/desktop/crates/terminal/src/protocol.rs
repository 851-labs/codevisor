use std::collections::VecDeque;
use std::{sync::Arc, time::Duration};

use alacritty_terminal::grid::Dimensions;
use desktop_core::{Client, Socket};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::{sync::Mutex, time::timeout};
use tokio_tungstenite::tungstenite::{Bytes, Message};
use uuid::Uuid;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_UNACKNOWLEDGED: usize = 256 * 1024;
const MAX_OFFLINE: usize = 64 * 1024;

#[derive(Clone)]
pub(super) struct Session {
    client: Client,
    key: String,
    cwd: String,
    lifecycle: Arc<Mutex<()>>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Created {
    pub websocket_path: String,
    pub next_output_seq: u64,
}

impl Session {
    pub fn new(client: Client, key: String, cwd: String) -> Self {
        Self {
            client,
            key,
            cwd,
            lifecycle: Arc::default(),
        }
    }

    pub async fn request(&self, size: Size, attach_only: bool) -> anyhow::Result<Created> {
        let mut body = json!({
            "sessionId": self.key,
            "cwd": self.cwd,
            "cols": size.cols,
            "rows": size.rows,
        });
        if attach_only {
            body["attachOnly"] = true.into();
            return timeout(CONNECT_TIMEOUT, self.client.post("/v1/terminals", &body)).await?;
        }

        // An in-flight create can still start a shell after its pane is dropped.
        // Serialize explicit deletion behind that request, including during restart.
        let guard = self.lifecycle.clone().lock_owned().await;
        let client = self.client.clone();
        desktop_core::spawn(async move {
            let _guard = guard;
            timeout(CONNECT_TIMEOUT, client.post("/v1/terminals", &body)).await?
        })
        .await?
    }

    pub async fn connect(&self, path: &str, last: u64) -> anyhow::Result<Socket> {
        let url = format!("{path}?lastOutputSeq={last}&protocol=2");
        timeout(CONNECT_TIMEOUT, self.client.socket(&url)).await?
    }

    pub async fn delete(&self) -> anyhow::Result<()> {
        let _guard = self.lifecycle.lock().await;
        let path = format!("/v1/terminals/session/{}", desktop_core::segment(&self.key));
        let result = timeout(
            CONNECT_TIMEOUT,
            self.client.delete::<serde_json::Value>(&path),
        )
        .await?;
        if let Err(error) = result
            && !error
                .downcast_ref::<desktop_core::ServerError>()
                .is_some_and(|e| e.status.as_u16() == 404)
        {
            return Err(error);
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
pub(super) struct Size {
    pub cols: usize,
    pub rows: usize,
}

impl Dimensions for Size {
    fn total_lines(&self) -> usize {
        self.rows
    }
    fn screen_lines(&self) -> usize {
        self.rows
    }
    fn columns(&self) -> usize {
        self.cols
    }
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Frame {
    Ready,
    Ack {
        client_seq: u64,
    },
    Pong {
        t: f64,
    },
    Size(Size),
    Output {
        seq: u64,
        #[serde(default)]
        reset: bool,
        #[serde(deserialize_with = "text_bytes")]
        data: Bytes,
    },
    Exit {
        seq: u64,
        exit_code: Option<i32>,
    },
    Error {
        message: String,
    },
}

fn text_bytes<'de, D: serde::Deserializer<'de>>(decoder: D) -> Result<Bytes, D::Error> {
    String::deserialize(decoder).map(Bytes::from)
}

impl Frame {
    pub fn decode(message: Message) -> Option<Self> {
        match message {
            Message::Text(json) => serde_json::from_str(&json).ok(),
            Message::Binary(bytes) => {
                let header = bytes.get(..9)?;
                let reset = match header[0] {
                    1 => false,
                    2 => true,
                    _ => return None,
                };
                let seq = u64::from_be_bytes(header[1..].try_into().ok()?);
                Some(Self::Output {
                    seq,
                    reset,
                    data: bytes.slice(9..),
                })
            }
            _ => None,
        }
    }
}

#[derive(Default)]
pub(super) struct Replay {
    pub last: u64,
    pub live: u64,
}

impl Replay {
    pub fn accept(&mut self, seq: u64, reset: bool) -> Option<bool> {
        if !reset && seq <= self.last {
            return None;
        }
        self.last = self.last.max(seq);
        Some(reset || seq < self.live)
    }
}

#[derive(Debug)]
pub(super) enum Outbound {
    Input(String),
    Reply(String),
    Resize(Size),
    Focus,
    Hide,
    Clear,
}

#[derive(Default, PartialEq)]
enum Protocol {
    #[default]
    Unknown,
    Legacy,
    V2,
}

pub(super) struct Outbox {
    id: Uuid,
    seq: u64,
    acknowledged: u64,
    claim: Option<u64>,
    server_size: Option<Size>,
    protocol: Protocol,
    pending: VecDeque<(u64, Message)>,
    pending_bytes: usize,
    offline: VecDeque<String>,
    offline_bytes: usize,
    pub hidden: bool,
    pub size: Size,
}

impl Outbox {
    pub fn new(size: Size) -> Self {
        Self {
            id: Uuid::new_v4(),
            seq: 0,
            acknowledged: 0,
            claim: None,
            protocol: Protocol::Unknown,
            server_size: None,
            pending: VecDeque::new(),
            pending_bytes: 0,
            offline: VecDeque::new(),
            offline_bytes: 0,
            hidden: false,
            size,
        }
    }

    pub fn ready(&mut self) -> Option<Outbound> {
        let negotiated = self.v2();
        self.protocol = Protocol::V2;
        if self.hidden {
            // A resize can already be in flight when we first learn that the
            // server supports hide. Subsequent attaches send hide directly.
            (!negotiated).then_some(Outbound::Hide)
        } else {
            self.claim.is_some().then_some(Outbound::Focus)
        }
    }

    pub fn legacy_if_unknown(&mut self) {
        if self.protocol == Protocol::Unknown {
            self.protocol = Protocol::Legacy;
            self.pending.clear();
            self.pending_bytes = 0;
        }
    }

    pub fn v2(&self) -> bool {
        self.protocol == Protocol::V2
    }

    pub fn acknowledge(&mut self, through: u64) {
        self.acknowledged = self.acknowledged.max(through.min(self.seq));
        while self.pending.front().is_some_and(|(seq, _)| *seq <= through) {
            self.remove_first();
        }
    }

    fn remove_first(&mut self) {
        if let Some((_, message)) = self.pending.pop_front() {
            self.pending_bytes -= message.len();
        }
    }

    pub fn server_resized(&mut self, size: Size) {
        self.server_size = Some(size);
        if size != self.size && self.claim.is_some_and(|seq| seq <= self.acknowledged) {
            self.claim = None;
        }
    }

    pub fn attached(&mut self) -> Vec<Message> {
        let mut messages: Vec<_> = self
            .pending
            .iter()
            .map(|(_, frame)| frame.clone())
            .collect();
        while let Some(input) = self.offline.pop_front() {
            messages.extend(self.prepare(Outbound::Input(input), true));
        }
        self.offline_bytes = 0;
        let visibility = if self.hidden {
            Outbound::Hide
        } else {
            Outbound::Resize(self.size)
        };
        messages.extend(self.prepare(visibility, true));
        messages
    }

    pub fn prepare(&mut self, send: Outbound, connected: bool) -> Option<Message> {
        let seq = self.seq + 1;
        let mut frame = match send {
            Outbound::Focus => {
                if self.hidden {
                    return None;
                }
                self.claim = Some(if connected && self.v2() {
                    seq
                } else {
                    u64::MAX
                });
                if !self.v2() {
                    return None;
                }
                json!({"type": "focus"})
            }
            Outbound::Hide => {
                self.hidden = true;
                self.claim = None;
                if !self.v2() {
                    return None;
                }
                json!({"type": "hide"})
            }
            Outbound::Resize(size) => {
                self.size = size;
                self.hidden = false;
                json!({"type": "resize", "cols": size.cols, "rows": size.rows})
            }
            Outbound::Clear if self.v2() && connected => json!({"type": "clear"}),
            Outbound::Clear => return self.prepare(Outbound::Input("\x0c".into()), connected),
            Outbound::Reply(data) => {
                if self.hidden
                    || (self.claim.is_none() && self.server_size.is_some_and(|s| s != self.size))
                {
                    return None;
                }
                json!({"type": "input", "data": data, "claim": false})
            }
            Outbound::Input(data) => {
                if data.is_empty() {
                    return None;
                }
                if !connected {
                    if self.offline_bytes + data.len() <= MAX_OFFLINE {
                        self.offline_bytes += data.len();
                        self.offline.push_back(data);
                    }
                    return None;
                }
                self.claim = Some(seq);
                json!({"type": "input", "data": data})
            }
        };
        if !connected {
            return None;
        }
        self.seq = seq;
        frame["clientId"] = json!(self.id);
        frame["clientSeq"] = json!(seq);
        let message = Message::text(frame.to_string());
        if self.protocol != Protocol::Legacy {
            self.pending_bytes += message.len();
            self.pending.push_back((seq, message.clone()));
            while self.pending_bytes > MAX_UNACKNOWLEDGED && self.pending.len() > 1 {
                self.remove_first();
            }
        }
        Some(message)
    }
}

#[derive(Default)]
pub(super) struct Latency(pub Option<f64>);

impl Latency {
    pub fn ping(&self, now: f64) -> Message {
        let mut ping = json!({"type": "ping", "t": now});
        if let Some(rtt) = self.0 {
            ping["srtt"] = rtt.into();
        }
        Message::text(ping.to_string())
    }

    pub fn pong(&mut self, now: f64, sent: f64) {
        let sample = (now - sent).max(0.0);
        self.0 = Some(self.0.map_or(sample, |rtt| rtt * 0.875 + sample * 0.125));
    }
}
