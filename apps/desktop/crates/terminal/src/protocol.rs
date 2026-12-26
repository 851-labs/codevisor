use std::collections::VecDeque;
mod input;
pub(super) use input::Input;
use input::Pending;
mod session;
pub use session::ShellTarget;
pub(super) use session::{Changed, Created, Session};

use alacritty_terminal::grid::Dimensions;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio_tungstenite::tungstenite::{Bytes, Message};
use uuid::Uuid;

const MAX_UNACKNOWLEDGED: usize = 256 * 1024;
const MAX_OFFLINE: usize = 64 * 1024;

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

pub(super) enum Outbound {
    Input(Input),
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
    pending: VecDeque<Pending>,
    pending_bytes: usize,
    evicted_paste: u64,
    offline: VecDeque<Input>,
    offline_bytes: usize,
    paste_overflow: bool,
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
            evicted_paste: 0,
            offline: VecDeque::new(),
            offline_bytes: 0,
            paste_overflow: false,
            hidden: false,
            size,
        }
    }

    pub fn ready(&mut self) -> Option<Outbound> {
        let negotiated = self.v2();
        self.protocol = Protocol::V2;
        if self.hidden {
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
            self.evicted_paste = 0;
        }
    }

    pub fn v2(&self) -> bool {
        self.protocol == Protocol::V2
    }

    pub fn acknowledge(&mut self, through: u64) {
        self.acknowledged = self.acknowledged.max(through.min(self.seq));
        while self
            .pending
            .front()
            .is_some_and(|pending| pending.seq <= through)
        {
            self.remove_first();
        }
    }

    fn remove_first(&mut self) {
        if let Some(pending) = self.pending.pop_front() {
            self.pending_bytes -= pending.message.len();
            if pending.paste_mode.is_some() && pending.seq > self.acknowledged {
                self.evicted_paste = pending.seq;
            }
        }
    }

    pub fn server_resized(&mut self, size: Size) {
        self.server_size = Some(size);
        if size != self.size && self.claim.is_some_and(|seq| seq <= self.acknowledged) {
            self.claim = None;
        }
    }

    pub fn prepare(&mut self, send: Outbound, connected: bool) -> Option<Message> {
        let mut paste_mode = None;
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
            Outbound::Clear if self.v2() => json!({"type": "clear"}),
            Outbound::Clear => return self.prepare(Outbound::Input("\x0c".into()), connected),
            Outbound::Reply(data) => {
                if self.hidden
                    || (self.claim.is_none() && self.server_size.is_some_and(|s| s != self.size))
                {
                    return None;
                }
                json!({"type": "input", "data": data, "claim": false})
            }
            Outbound::Input(input) => {
                if !connected {
                    self.enqueue(input);
                    return None;
                }
                let data = input.encode(&mut paste_mode)?;
                if data.is_empty() {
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
            self.pending.push_back(Pending {
                seq,
                message: message.clone(),
                paste_mode,
            });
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
