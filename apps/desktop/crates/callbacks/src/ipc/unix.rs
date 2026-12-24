use rustix::process::geteuid;
use std::io;
use tokio::net::{UnixListener, UnixStream};

pub(super) struct Incoming(UnixListener);

impl Incoming {
    pub(super) fn bind(channel: &str) -> io::Result<Self> {
        Ok(Self(UnixListener::bind(channel)?))
    }

    pub(super) async fn accept(&mut self) -> io::Result<UnixStream> {
        loop {
            let (stream, _) = self.0.accept().await?;
            if let Ok(stream) = trusted(stream, geteuid().as_raw()) {
                return Ok(stream);
            }
        }
    }
}

pub(super) async fn connect(channel: &str) -> io::Result<UnixStream> {
    trusted(UnixStream::connect(channel).await?, geteuid().as_raw())
}

fn trusted(stream: UnixStream, uid: u32) -> io::Result<UnixStream> {
    if stream.peer_cred()?.uid() != uid {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(stream)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    #[tokio::test]
    async fn denies_a_different_peer_uid_before_sending_any_data() {
        let (stream, mut peer) = UnixStream::pair().unwrap();
        let foreign = geteuid().as_raw().wrapping_add(1);
        let Err(error) = trusted(stream, foreign) else {
            panic!()
        };
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(peer.read(&mut [0]).await.unwrap(), 0);
    }
}
