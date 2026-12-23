use std::time::Duration;

use anyhow::{Result, anyhow};
use desktop_core::Socket;
use futures_util::{SinkExt, StreamExt, future::BoxFuture};
use tokio::time::{Instant, sleep, timeout};
use tokio_tungstenite::tungstenite::Message;

use crate::protocol::{Created, Frame, Latency, Session, Size};

const PING_INTERVAL: Duration = Duration::from_secs(5);
const IDLE_TIMEOUT: Duration = Duration::from_secs(20);

pub(super) enum Received {
    Opened(Created, Box<Socket>),
    Frame(Frame),
}

pub(super) enum Link {
    Opening(BoxFuture<'static, Result<Received>>),
    Connected(Box<Socket>),
    Stopped,
}

impl Link {
    pub fn open(
        session: Session,
        size: Size,
        previous: Option<Created>,
        last: u64,
        delay: Duration,
    ) -> Self {
        Self::Opening(Box::pin(async move {
            if !delay.is_zero() {
                sleep(delay).await;
            }
            let created = match previous {
                None => session.request(size, false).await?,
                Some(mut prior) => {
                    if let Ok(head) = session.request(size, true).await
                        && head.websocket_path == prior.websocket_path
                    {
                        prior.next_output_seq = prior.next_output_seq.max(head.next_output_seq);
                    }
                    prior
                }
            };
            let socket = session.connect(&created.websocket_path, last).await?;
            Ok(Received::Opened(created, Box::new(socket)))
        }))
    }

    pub fn connected(&self) -> bool {
        matches!(self, Self::Connected(_))
    }

    pub async fn receive(&mut self) -> Result<Received> {
        match self {
            Self::Opening(open) => open.await,
            Self::Connected(socket) => loop {
                let message = socket
                    .next()
                    .await
                    .ok_or_else(|| anyhow!("Terminal disconnected"))??;
                if let Message::Close(_) = message {
                    anyhow::bail!("Terminal disconnected");
                }
                if let Some(frame) = Frame::decode(message) {
                    return Ok(Received::Frame(frame));
                }
            },
            Self::Stopped => std::future::pending().await,
        }
    }

    pub async fn send(&mut self, message: Message) -> Result<()> {
        if let Self::Connected(socket) = self {
            timeout(PING_INTERVAL, socket.send(message)).await??;
        }
        Ok(())
    }
}

pub(super) struct Heartbeat {
    origin: Instant,
    pub next: Instant,
    pub latency: Latency,
    last_pong: Instant,
}

impl Heartbeat {
    pub fn new() -> Self {
        let now = Instant::now();
        Self {
            origin: now,
            next: now,
            last_pong: now,
            latency: Latency::default(),
        }
    }

    pub fn ready(&mut self) {
        self.last_pong = Instant::now();
        self.next = self.last_pong;
    }

    fn millis(&self) -> f64 {
        self.origin.elapsed().as_secs_f64() * 1000.0
    }

    pub fn ping(&mut self) -> Result<Message> {
        if self.last_pong.elapsed() > IDLE_TIMEOUT {
            anyhow::bail!("Terminal connection timed out");
        }
        self.next = Instant::now() + PING_INTERVAL;
        Ok(self.latency.ping(self.millis()))
    }

    pub fn pong(&mut self, sent: f64) {
        self.last_pong = Instant::now();
        self.latency.pong(self.millis(), sent);
    }
}
