use crate::audio::Subscription;
use futures::{SinkExt, channel::mpsc};
use serde_json::Value;
use std::{
    io,
    pin::Pin,
    task::{Context, Poll, ready},
};
use tokio::io::AsyncWrite;
use tokio_tungstenite::tungstenite::Message;

#[derive(Clone)]
pub(super) struct Output(mpsc::Sender<Message>);

impl Output {
    pub fn channel() -> (Self, mpsc::Receiver<Message>) {
        let (tx, rx) = mpsc::channel(32);
        (Self(tx), rx)
    }

    pub async fn send(&mut self, value: Value) -> anyhow::Result<()> {
        self.0.send(Message::text(value.to_string())).await?;
        Ok(())
    }

    pub async fn quality(
        &mut self,
        level: super::quality::Level,
        local_pointer: bool,
    ) -> anyhow::Result<()> {
        self.0
            .send(Message::binary(level.encodings(local_pointer)))
            .await?;
        Ok(())
    }
}

impl Subscription for Output {
    async fn set_audio(&mut self, enabled: bool) -> anyhow::Result<()> {
        if enabled {
            self.0.try_send(Message::text("audio:subscribe"))?;
        } else {
            self.0.feed(Message::text("audio:unsubscribe")).await?;
        }
        Ok(())
    }
}

impl AsyncWrite for Output {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        ready!(self.0.poll_ready(cx)).map_err(io::Error::other)?;
        self.0
            .start_send(Message::binary(buf.to_vec()))
            .map_err(io::Error::other)?;
        Poll::Ready(Ok(buf.len()))
    }

    fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }

    fn poll_shutdown(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vnc::quality::Level;
    use futures::StreamExt;
    use serde_json::json;
    use tokio::io::AsyncWriteExt;

    #[tokio::test]
    async fn a_stalled_wire_cannot_delay_new_subscriptions_or_lose_unsubscriptions() {
        let (tx, mut rx) = mpsc::channel(0);
        let mut wire = Output(tx);
        wire.set_audio(true).await.unwrap();
        let mut stop = Box::pin(wire.set_audio(false));
        assert!(futures::poll!(&mut stop).is_pending());
        assert_eq!(rx.next().await, Some(Message::text("audio:subscribe")));
        stop.await.unwrap();
        let mut restart = Box::pin(wire.set_audio(true));
        assert!(matches!(futures::poll!(&mut restart), Poll::Ready(Err(_))));
        drop(restart);
        assert_eq!(rx.next().await, Some(Message::text("audio:unsubscribe")));
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn sound_subscriptions_use_raw_control_text_and_preserve_rfb_order() {
        let (mut wire, mut rx) = Output::channel();
        let mut sound = wire.clone();
        sound.set_audio(true).await.unwrap();
        wire.write_all(&[3, 1]).await.unwrap();
        sound.set_audio(false).await.unwrap();
        assert_eq!(rx.next().await, Some(Message::text("audio:subscribe")));
        assert_eq!(rx.next().await, Some(Message::binary(vec![3, 1])));
        assert_eq!(rx.next().await, Some(Message::text("audio:unsubscribe")));
        drop(rx);
        assert!(sound.set_audio(true).await.is_err());
    }

    #[tokio::test]
    async fn a_large_rfb_write_stays_intact_between_control_and_quality_messages() {
        let (mut output, mut rx) = Output::channel();
        let mut rfb = output.clone();
        let text = vec![7u8; 65544];
        output.send(json!({"type":"request"})).await.unwrap();
        rfb.write_all(&text).await.unwrap();
        output.quality(Level::Jpeg8, false).await.unwrap();
        assert!(matches!(rx.next().await, Some(Message::Text(_))));
        assert_eq!(rx.next().await, Some(Message::binary(text)));
        assert_eq!(
            rx.next().await,
            Some(Message::binary(Level::Jpeg8.encodings(false)))
        );
    }
}
