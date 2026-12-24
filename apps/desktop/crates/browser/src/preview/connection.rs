use super::{
    frames::Decoder,
    protocol::{self, Message, Preview, Settings, Subscription},
};
use desktop_core::{Client, Socket};
use futures::{SinkExt, StreamExt};
use std::time::Duration;
use tokio::sync::watch;
use uuid::Uuid;

pub(super) async fn run(
    client: Client,
    session: Uuid,
    mut settings: watch::Receiver<Settings>,
    updates: watch::Sender<Preview>,
) -> anyhow::Result<()> {
    let path = protocol::path(session);
    let mut subscription = Subscription::default();
    let mut backoff = Duration::from_millis(500);
    while !updates.is_closed() {
        if let Ok(mut socket) = client.socket(&path).await {
            backoff = Duration::from_millis(500);
            let _ = stream(&mut socket, &mut subscription, &mut settings, &updates).await;
            subscription.disconnect();
            updates.send(subscription.preview.clone())?;
        } else {
            backoff = (backoff * 2).min(Duration::from_secs(15));
        }
        tokio::time::sleep(backoff).await;
    }
    Ok(())
}

async fn stream(
    socket: &mut Socket,
    subscription: &mut Subscription,
    settings: &mut watch::Receiver<Settings>,
    updates: &watch::Sender<Preview>,
) -> anyhow::Result<()> {
    let mut decoder = Decoder::default();
    loop {
        tokio::select! {
            changed = settings.changed() => changed?,
            data = socket.next() => {
                let Some(data) = data else { return Ok(()) };
                let data = data?;
                if data.is_close() {
                    return Ok(());
                }
                if !data.is_text() && !data.is_binary() {
                    continue;
                }
                match Message::parse(&data.into_data()) {
                    Some(Message::Status { state, title, url }) => subscription.status(state, title, url),
                    Some(Message::Tool { tool }) => subscription.preview.tool = Some(tool),
                    Some(Message::Frame { data }) => {
                        if let Some(epoch) = subscription.epoch() {
                            decoder.submit(epoch, data);
                        }
                        continue;
                    }
                    None => continue,
                }
            }
            frame = decoder.next(), if decoder.busy() => {
                if let Some((epoch, image)) = frame && subscription.accept(epoch, image) {
                    updates.send(subscription.preview.clone())?;
                }
                continue;
            }
        }
        let settings = *settings.borrow_and_update();
        for command in subscription.configure(settings) {
            socket.send(serde_json::to_string(&command)?.into()).await?;
        }
        updates.send(subscription.preview.clone())?;
    }
}
