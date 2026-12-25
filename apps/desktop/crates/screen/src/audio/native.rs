use super::{Player, Sink, Subscription, enabled};
use crate::session::Updates;
use anyhow::Result;
use codevisor_net::{MessageKind, MessageStream, NetConnection};
use tokio::time::{Duration, timeout};

const IO_TIMEOUT: Duration = Duration::from_secs(5);
const CHANNEL: u8 = 7;
const SUBSCRIBE: [u8; 2] = [1, 0];
const UNSUBSCRIBE: [u8; 2] = [1, 1];

pub(crate) async fn run(connection: &NetConnection, sink: &Sink, updates: &Updates) {
    let mut player = Player::new(updates);
    if enabled(&mut player.settings).await.is_ok() {
        let open = async {
            let stream = connection.open_message_stream().await?;
            stream.send(MessageKind::Binary, &[CHANNEL]).await?;
            Ok::<_, anyhow::Error>(stream)
        };
        if let Ok(Ok(stream)) = timeout(IO_TIMEOUT, open).await {
            tokio::select! {
                _ = read(&stream, sink) => {},
                _ = player.playback(&stream, sink) => {},
            }
        }
        player.unavailable();
    }
}

async fn read(stream: &MessageStream, sink: &Sink) -> Result<()> {
    while let Some(message) = stream.recv().await? {
        if message.kind == MessageKind::Binary {
            sink.receive(&message.payload);
        }
    }
    Ok(())
}

impl Subscription for &MessageStream {
    async fn set_audio(&mut self, enabled: bool) -> Result<()> {
        let message = if enabled { SUBSCRIBE } else { UNSUBSCRIBE };
        timeout(IO_TIMEOUT, self.send(MessageKind::Binary, &message)).await?
    }
}
