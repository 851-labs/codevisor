use std::time::Duration;

use anyhow::{Result, bail};
use codevisor_net::{MAX_MESSAGE_BYTES, MessageKind, MessageStream, NetConnection};
use socket2::SockRef;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[cfg(unix)]
mod local {
    use std::os::fd::IntoRawFd;
    pub use std::os::unix::net::UnixStream as Socket;
    pub use tokio::net::{
        UnixStream as Stream,
        unix::{OwnedReadHalf, OwnedWriteHalf},
    };

    pub fn pair(_: u64) -> std::io::Result<(Socket, Socket)> {
        Socket::pair()
    }
    pub fn detach(socket: Socket) -> i64 {
        socket.into_raw_fd().into()
    }
}

#[cfg(windows)]
#[path = "windows.rs"]
mod local;
use local::{OwnedReadHalf, OwnedWriteHalf, Stream};

const TEXT: u8 = MessageKind::Text as u8;
const BINARY: u8 = MessageKind::Binary as u8;
const CLOSE: u8 = 2;
const HEAD_BYTES: usize = 5;
const CODE_BYTES: usize = 4;
const NORMAL: u32 = 1000;
const BROKEN: u32 = 1006;
const UNSUPPORTED: u32 = 1;
const LOCAL_BUFFER_BYTES: usize = 1024 * 1024;
const OPENING: Duration = Duration::from_secs(10);

pub fn local_end(connection: NetConnection, service: &[u8], socket: u64) -> Result<i64> {
    if connection.alpn() != service {
        connection.close(UNSUPPORTED, "unsupported service");
        bail!("unsupported service");
    }
    let (ours, theirs) = local::pair(socket)?;
    for end in [&ours, &theirs] {
        SockRef::from(end).set_send_buffer_size(LOCAL_BUFFER_BYTES)?;
        SockRef::from(end).set_recv_buffer_size(LOCAL_BUFFER_BYTES)?;
    }
    ours.set_nonblocking(true)?;
    tokio::spawn(carry(connection, Stream::from_std(ours)?));
    Ok(local::detach(theirs))
}

async fn carry(connection: NetConnection, local: Stream) {
    let Ok(Ok(stream)) = tokio::time::timeout(OPENING, connection.accept_message_stream()).await
    else {
        connection.close(BROKEN, "no message stream");
        return;
    };
    let (mut reader, mut writer) = local.into_split();
    let (code, reason) = tokio::select! {
        ending = send_out(&mut reader, &stream) => ending,
        ending = bring_in(&stream, &mut writer) => ending,
    };
    connection.close(code, &reason);
}

async fn send_out(reader: &mut OwnedReadHalf, stream: &MessageStream) -> (u32, String) {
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

async fn bring_in(stream: &MessageStream, writer: &mut OwnedWriteHalf) -> (u32, String) {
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

async fn next_from(reader: &mut OwnedReadHalf) -> Result<(u8, Vec<u8>)> {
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
    (u32::from_be_bytes(*code), crate::bytes::text(reason))
}
