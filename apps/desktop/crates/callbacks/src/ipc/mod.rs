#[cfg(unix)]
#[path = "unix.rs"]
mod native;
#[cfg(windows)]
#[path = "windows.rs"]
mod native;
#[cfg(test)]
mod tests;

use crate::{Callbacks, Launch, Registration, invalid, link};
use std::{io, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::mpsc::{Permit, Sender},
    task::JoinSet,
    time::{sleep, timeout},
};

const HANDOFF_TIMEOUT: Duration = Duration::from_secs(3);
const IDENTIFY_TIMEOUT: Duration = Duration::from_secs(1);
const STARTUP_RETRY: Duration = Duration::from_millis(50);
const MAX_PENDING: usize = 16;
const ACCEPTED: u8 = 1;

pub struct Listener {
    incoming: native::Incoming,
    target: Callbacks,
}

enum Role {
    Launcher,
    Owner,
}

impl Callbacks {
    pub fn bind(&self) -> io::Result<Listener> {
        self.bind_at(&self.channel())
    }

    fn bind_at(&self, channel: &str) -> io::Result<Listener> {
        Ok(Listener {
            incoming: native::Incoming::bind(channel)?,
            target: self.clone(),
        })
    }

    fn channel(&self) -> String {
        let name = format!("Codevisor.Rust.{}.{}", self.scheme, self.profile);
        #[cfg(unix)]
        let name = format!("\0{name}.{}", rustix::process::geteuid().as_raw());
        name
    }

    fn activation_frame(&self) -> String {
        format!("\0activate:{}:{}", self.scheme, self.profile)
    }

    pub async fn activate(&self) -> io::Result<()> {
        self.activate_at(&self.channel()).await
    }

    async fn activate_at(&self, channel: &str) -> io::Result<()> {
        timeout(HANDOFF_TIMEOUT, async {
            let stream = self.connect(channel).await?;
            send(stream, &self.activation_frame()).await
        })
        .await?
    }

    async fn connect(&self, channel: &str) -> io::Result<impl AsyncRead + AsyncWrite + Unpin> {
        loop {
            match timeout(IDENTIFY_TIMEOUT, self.try_connect(channel)).await {
                Ok(Err(error)) if retryable(&error) => {}
                Ok(result) => return result,
                Err(_) => {}
            }
            sleep(STARTUP_RETRY).await;
        }
    }

    async fn try_connect(&self, channel: &str) -> io::Result<impl AsyncRead + AsyncWrite + Unpin> {
        let mut stream = native::connect(channel).await?;
        self.identify(&mut stream, Role::Launcher).await?;
        Ok(stream)
    }

    async fn accept(
        &self,
        mut stream: impl AsyncRead + AsyncWrite + Unpin,
        sender: &Sender<String>,
        activation: Option<&Sender<()>>,
    ) -> io::Result<()> {
        self.identify(&mut stream, Role::Owner).await?;
        receive(stream, self, sender, activation).await
    }

    async fn identify(
        &self,
        stream: &mut (impl AsyncRead + AsyncWrite + Unpin),
        role: Role,
    ) -> io::Result<()> {
        let (local, remote) = match role {
            Role::Launcher => ("launcher", "owner"),
            Role::Owner => ("owner", "launcher"),
        };
        let header = |role: &str| format!("Codevisor/2/{role}/{}/{}", self.scheme, self.profile);
        stream.write_all(header(local).as_bytes()).await?;
        let expected = header(remote);
        let mut peer = vec![0; expected.len()];
        stream.read_exact(&mut peer).await?;
        if peer != expected.as_bytes() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(())
    }
}

fn retryable(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
    ) || disconnected(error)
}

fn disconnected(error: &io::Error) -> bool {
    use io::ErrorKind::{BrokenPipe, ConnectionAborted, ConnectionReset, UnexpectedEof};
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{ERROR_NO_DATA, ERROR_PIPE_NOT_CONNECTED};
        if matches!(
            error.raw_os_error().map(|code| code as u32),
            Some(ERROR_NO_DATA | ERROR_PIPE_NOT_CONNECTED)
        ) {
            return true;
        }
    }
    matches!(
        error.kind(),
        ConnectionReset | ConnectionAborted | BrokenPipe | UnexpectedEof
    )
}

impl Launch {
    #[cfg(any(target_os = "linux", windows))]
    pub async fn forward(self) -> io::Result<()> {
        if cfg!(debug_assertions) && self.target.scheme == crate::BUNDLE {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let target = self.target.clone();
        self.forward_to(&self.target.channel(), async move {
            tokio::task::spawn_blocking(move || target.registration())
                .await
                .map_err(|_| io::ErrorKind::Interrupted)?
        })
        .await
    }

    async fn forward_to(
        &self,
        channel: &str,
        registration: impl Future<Output = io::Result<Registration>>,
    ) -> io::Result<()> {
        timeout(HANDOFF_TIMEOUT, async {
            let stream = self.target.connect(channel).await?;
            if registration.await? != Registration::Registered {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            send(stream, &self.url).await
        })
        .await?
    }
}

impl Listener {
    pub async fn run(self, sender: Sender<String>) -> io::Result<()> {
        self.serve(sender, None).await
    }

    pub async fn run_with_activation(
        self,
        sender: Sender<String>,
        activation: Sender<()>,
    ) -> io::Result<()> {
        self.serve(sender, Some(activation)).await
    }

    async fn serve(
        mut self,
        sender: Sender<String>,
        activation: Option<Sender<()>>,
    ) -> io::Result<()> {
        let mut pending = JoinSet::new();
        loop {
            tokio::select! {
                _ = sender.closed() => return Ok(()),
                _ = pending.join_next(), if !pending.is_empty() => {}
                stream = self.incoming.accept(), if pending.len() < MAX_PENDING => {
                    let stream = match stream {
                        Err(error) if disconnected(&error) => continue,
                        result => result?,
                    };
                    let target = self.target.clone();
                    let sender = sender.clone();
                    let activation = activation.clone();
                    pending.spawn(async move {
                        let request = target.accept(stream, &sender, activation.as_ref());
                        let _ = timeout(HANDOFF_TIMEOUT, request).await;
                    });
                }
            }
        }
    }
}

async fn send(mut stream: impl AsyncRead + AsyncWrite + Unpin, frame: &str) -> io::Result<()> {
    stream
        .write_u16(u16::try_from(frame.len()).map_err(|_| invalid())?)
        .await?;
    stream.write_all(frame.as_bytes()).await?;
    if stream.read_u8().await? != ACCEPTED {
        return Err(io::ErrorKind::ConnectionRefused.into());
    }
    Ok(())
}

async fn receive(
    mut stream: impl AsyncRead + AsyncWrite + Unpin,
    target: &Callbacks,
    sender: &Sender<String>,
    activation: Option<&Sender<()>>,
) -> io::Result<()> {
    let size = usize::from(stream.read_u16().await?);
    if !(1..=link::MAX_URL).contains(&size) {
        return Err(invalid());
    }

    let mut bytes = vec![0; size];
    stream.read_exact(&mut bytes).await?;
    let frame = String::from_utf8(bytes).map_err(|_| invalid())?;
    if target.classify(&frame).is_some() {
        reserve(&mut stream, sender).await?.send(frame);
    } else if let Some(activation) = activation
        && frame == target.activation_frame()
    {
        reserve(&mut stream, activation).await?.send(());
    } else {
        return Err(invalid());
    }
    stream.write_u8(ACCEPTED).await
}

async fn reserve<'a, T>(
    stream: &mut (impl AsyncRead + Unpin),
    sender: &'a Sender<T>,
) -> io::Result<Permit<'a, T>> {
    tokio::select! {
        biased;
        _ = stream.read_u8() => Err(io::ErrorKind::BrokenPipe.into()),
        permit = sender.reserve() => permit.map_err(|_| io::ErrorKind::BrokenPipe.into()),
    }
}
