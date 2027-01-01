//! The local end of a Codevisor channel. Both programs use the same framed stream.
use anyhow::{Result, bail};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::{MAX_MESSAGE_BYTES, MessageKind, MessageStream, NetConnection};

const TEXT: u8 = MessageKind::Text as u8;
const BINARY: u8 = MessageKind::Binary as u8;
const CLOSE: u8 = 2;
const HEAD_BYTES: usize = 5;
const CODE_BYTES: usize = 4;
const NORMAL: u32 = 1000;
const BROKEN: u32 = 1006;

pub async fn carry<S>(connection: NetConnection, stream: MessageStream, local: S)
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let (mut reader, mut writer) = tokio::io::split(local);
    let (code, reason) = tokio::select! {
        ending = send_out(&mut reader, &stream) => ending,
        ending = bring_in(&stream, &mut writer) => ending,
    };
    connection.close(code, &reason);
}

async fn send_out(reader: &mut (impl AsyncRead + Unpin), stream: &MessageStream) -> (u32, String) {
    loop {
        let Ok((kind, payload)) = next_from(reader).await else {
            return (NORMAL, String::new());
        };
        if kind == CLOSE {
            return ending_of(&payload);
        }
        let kind = if kind == TEXT {
            MessageKind::Text
        } else {
            MessageKind::Binary
        };
        if stream.send(kind, &payload).await.is_err() {
            return (BROKEN, "send failed".into());
        }
    }
}

async fn bring_in(stream: &MessageStream, writer: &mut (impl AsyncWrite + Unpin)) -> (u32, String) {
    loop {
        let message = match stream.recv().await {
            Ok(Some(message)) => message,
            Ok(None) => break,
            Err(_) => return (BROKEN, "receive failed".into()),
        };
        let mut head = [0; HEAD_BYTES];
        head[0] = message.kind as u8;
        head[1..].copy_from_slice(&(message.payload.len() as u32).to_be_bytes());
        if writer.write_all(&head).await.is_err()
            || writer.write_all(&message.payload).await.is_err()
        {
            break;
        }
    }
    (NORMAL, String::new())
}

async fn next_from(reader: &mut (impl AsyncRead + Unpin)) -> Result<(u8, Vec<u8>)> {
    let mut head = [0; HEAD_BYTES];
    reader.read_exact(&mut head).await?;
    let length = u32::from_be_bytes([head[1], head[2], head[3], head[4]]) as usize;
    if length > MAX_MESSAGE_BYTES || !matches!(head[0], TEXT | BINARY | CLOSE) {
        bail!("malformed local message");
    }
    let mut payload = vec![0; length];
    reader.read_exact(&mut payload).await?;
    Ok((head[0], payload))
}

fn ending_of(payload: &[u8]) -> (u32, String) {
    let Some((code, reason)) = payload.split_first_chunk::<CODE_BYTES>() else {
        return (NORMAL, String::new());
    };
    (
        u32::from_be_bytes(*code),
        String::from_utf8_lossy(reason).into_owned(),
    )
}
