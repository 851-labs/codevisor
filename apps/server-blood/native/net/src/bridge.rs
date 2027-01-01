use std::time::Duration;

use anyhow::{Result, bail};
use codevisor_net::NetConnection;
use socket2::SockRef;

#[cfg(unix)]
mod local {
    use std::os::fd::IntoRawFd;
    pub use std::os::unix::net::UnixStream as Socket;
    pub use tokio::net::UnixStream as Stream;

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
use local::Stream;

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
    codevisor_net::local_channel::carry(connection, stream, local).await;
}
