use crate::{
    channel::{Channel, Sender},
    crypto::TAG_BYTES,
    proxy::Event,
};
use anyhow::Result;
use futures_util::{
    FutureExt, StreamExt,
    future::BoxFuture,
    stream::{self, BoxStream},
};
use hyper::body::Bytes;
use std::{
    io,
    pin::Pin,
    sync::Arc,
    task::{Context, Poll, ready},
};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

pub(super) const MAX_CHUNK: usize = 64 * 1024;

/// One encrypted codevisor-loopback channel. A sealed empty payload ends
/// only the sender's half of the stream.
pub(super) struct ByteStream {
    tx: Arc<Sender>,
    incoming: BoxStream<'static, Result<Bytes>>,
    buffered: Bytes,
    pending: Option<BoxFuture<'static, Result<()>>>,
    shutdown: bool,
    sent: bool,
}

impl ByteStream {
    pub fn new(channel: Channel) -> Self {
        let tx = Arc::new(channel.tx);
        let sender = tx.clone();
        let incoming = stream::try_unfold((channel.rx, 0), move |(mut rx, consumed)| {
            let tx = sender.clone();
            async move {
                if consumed > 0 {
                    tx.grant(consumed).await?;
                }
                let data = tx
                    .receive_bytes(&mut rx)
                    .await
                    .inspect_err(|_| Event::MachineClosed.trace())?;
                if consumed == 0 {
                    Event::FirstReceive.trace();
                }
                let cost = data.len() + TAG_BYTES;
                if data.is_empty() {
                    tx.grant(cost).await?;
                    return Ok(None);
                }
                Ok(Some((Bytes::from(data), (rx, cost))))
            }
        });
        Self {
            tx,
            incoming: incoming.fuse().boxed(),
            buffered: Bytes::new(),
            pending: None,
            shutdown: false,
            sent: false,
        }
    }

    fn queue(&mut self, payload: Vec<u8>) {
        let tx = self.tx.clone();
        self.pending = Some(async move { tx.send_bytes(payload).await }.boxed());
    }
}

impl AsyncRead for ByteStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        dst: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        if self.buffered.is_empty() && dst.remaining() > 0 {
            let Some(chunk) = ready!(self.incoming.poll_next_unpin(cx)) else {
                return Poll::Ready(Ok(()));
            };
            self.buffered = chunk.map_err(io::Error::other)?;
        }
        let n = dst.remaining().min(self.buffered.len());
        dst.put_slice(&self.buffered.split_to(n));
        Poll::Ready(Ok(()))
    }
}

impl AsyncWrite for ByteStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        data: &[u8],
    ) -> Poll<io::Result<usize>> {
        ready!(self.as_mut().poll_flush(cx))?;
        if self.shutdown {
            return Poll::Ready(Err(io::ErrorKind::BrokenPipe.into()));
        }
        let n = data.len().min(MAX_CHUNK);
        if n > 0 {
            let mut payload = Vec::with_capacity(n + TAG_BYTES);
            payload.extend_from_slice(&data[..n]);
            self.queue(payload);
        }
        Poll::Ready(Ok(n))
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        if let Some(send) = &mut self.pending {
            let result = ready!(send.poll_unpin(cx));
            self.pending = None;
            result.map_err(io::Error::other)?;
            if !self.sent {
                Event::FirstSend.trace();
                self.sent = true;
            }
        }
        Poll::Ready(Ok(()))
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        ready!(self.as_mut().poll_flush(cx))?;
        if !self.shutdown {
            self.shutdown = true;
            self.queue(Vec::new());
        }
        self.poll_flush(cx)
    }
}
