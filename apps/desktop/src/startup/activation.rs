use crate::{
    profile::{Directory, Profile, Writer},
    shell::tray,
};
use anyhow::{Context, Result, ensure};
use gpui::App;
use objc2::rc::autoreleasepool;
use objc2_foundation::NSBundle;
use std::{
    ffi::{CStr, OsStr, OsString, c_char},
    fs::{self, TryLockError},
    io::{self, ErrorKind},
    os::unix::{
        ffi::OsStrExt,
        fs::{FileTypeExt, MetadataExt},
        net::SocketAddr,
    },
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    sync::watch,
    task::JoinSet,
    time::{sleep, timeout},
};

const HANDOFF_TIMEOUT: Duration = Duration::from_secs(3);
const IDENTIFY_TIMEOUT: Duration = Duration::from_secs(1);
const STARTUP_RETRY: Duration = Duration::from_millis(50);
const MAX_PENDING: usize = 16;
const ACTIVATE: &[u8; 8] = b"activate";
const ACCEPTED: &[u8; 1] = &[1];

pub(super) enum Owner {
    Listening(watch::Receiver<()>),
    Recovery,
}

pub(super) fn prepare(loaded: &Result<(Profile, Writer)>) -> Option<Owner> {
    match loaded {
        Ok((profile, _)) => Some(Owner::Listening(start(profile))),
        Err(error) if locked(error) && activate_owner().is_ok() => None,
        Err(_) => Some(Owner::Recovery),
    }
}

impl Owner {
    pub(super) fn listen(self, profile: &Profile, cx: &mut App) {
        let mut incoming = match self {
            Self::Listening(incoming) => incoming,
            Self::Recovery => start(profile),
        };
        cx.defer(move |cx| {
            cx.spawn(async move |cx| {
                while incoming.changed().await.is_ok() {
                    cx.update(tray::reopen);
                }
            })
            .detach();
        });
    }
}

fn locked(error: &anyhow::Error) -> bool {
    matches!(
        error.downcast_ref::<TryLockError>(),
        Some(TryLockError::WouldBlock)
    )
}

fn activate_owner() -> Result<()> {
    let endpoint = Bundle::current()?.endpoint(&Profile::location()?)?;
    Ok(tokio::runtime::Handle::current().block_on(endpoint.activate())?)
}

fn start(profile: &Profile) -> watch::Receiver<()> {
    let directory = profile.directory.clone();
    let (sender, incoming) = watch::channel(());
    desktop_core::spawn(async move {
        if let Err(error) = serve(directory, sender).await {
            eprintln!("Could not listen for Codevisor launches. {error}");
        }
    });
    incoming
}

async fn serve(directory: Directory, sender: watch::Sender<()>) -> Result<()> {
    let listener = Bundle::current()?.bind(directory).await?;
    listener.run(sender).await
}

struct Bundle {
    id: OsString,
    temp: PathBuf,
}

impl Bundle {
    fn current() -> Result<Self> {
        let id = autoreleasepool(|_| {
            NSBundle::mainBundle()
                .bundleIdentifier()
                .map(|s| s.to_string())
        });
        let id = match id {
            Some(id) => id.into(),
            None => std::env::current_exe()?.into_os_string(),
        };
        Ok(Self {
            id,
            temp: private_temp()?,
        })
    }

    fn endpoint(&self, profile: &Path) -> Result<Endpoint> {
        let mut scope = b"Codevisor/Rust/activation/1\0".to_vec();
        scope.extend_from_slice(self.id.as_bytes());
        scope.push(0);
        scope.extend_from_slice(profile.as_os_str().as_bytes());
        let key = digest(&scope)?;
        let suffix = u128::from_be_bytes(key[..16].try_into()?);
        let path = self.temp.join(format!("cv-{suffix:032x}"));
        SocketAddr::from_pathname(&path)?;
        Ok(Endpoint { path, key })
    }

    async fn bind(&self, directory: Directory) -> Result<Listener> {
        let endpoint = self.endpoint(directory.checked()?)?;
        let incoming = match UnixListener::bind(&endpoint.path) {
            Ok(listener) => listener,
            Err(error) if error.kind() == ErrorKind::AddrInUse => {
                let stale = SocketId::at(&endpoint.path)?;
                let probe = timeout(IDENTIFY_TIMEOUT, UnixStream::connect(&endpoint.path)).await?;
                if !matches!(probe, Err(ref e) if e.kind() == ErrorKind::ConnectionRefused) {
                    return Err(error.into());
                }
                stale.remove(&endpoint.path, &directory)?;
                UnixListener::bind(&endpoint.path)?
            }
            Err(error) => return Err(error.into()),
        };
        let socket = SocketId::at(&endpoint.path)?;
        Ok(Listener {
            directory,
            endpoint,
            incoming,
            socket,
        })
    }
}

struct Endpoint {
    path: PathBuf,
    key: [u8; 32],
}

impl Endpoint {
    async fn activate(&self) -> io::Result<()> {
        timeout(HANDOFF_TIMEOUT, async {
            let mut stream = loop {
                match timeout(IDENTIFY_TIMEOUT, self.connect()).await {
                    Ok(Err(e)) if retryable(&e) => {}
                    Ok(result) => break result?,
                    Err(_) => {}
                }
                sleep(STARTUP_RETRY).await;
            };
            stream.write_all(ACTIVATE).await?;
            stream.write_all(&self.key).await?;
            expect(&mut stream, ACCEPTED).await
        })
        .await?
    }

    async fn connect(&self) -> io::Result<UnixStream> {
        SocketId::at(&self.path)?;
        let mut stream = UnixStream::connect(&self.path).await?;
        verify_peer(&stream, uid())?;
        expect(&mut stream, &self.key).await?;
        Ok(stream)
    }
}

fn retryable(error: &io::Error) -> bool {
    use ErrorKind::*;
    matches!(
        error.kind(),
        NotFound
            | ConnectionRefused
            | ConnectionAborted
            | ConnectionReset
            | BrokenPipe
            | UnexpectedEof
    )
}

struct Listener {
    directory: Directory,
    endpoint: Endpoint,
    incoming: UnixListener,
    socket: SocketId,
}

impl Listener {
    async fn run(self, sender: watch::Sender<()>) -> Result<()> {
        let mut pending = JoinSet::new();
        loop {
            tokio::select! {
                _ = sender.closed() => return Ok(()),
                _ = pending.join_next(), if !pending.is_empty() => {}
                result = self.incoming.accept(), if pending.len() < MAX_PENDING => {
                    let (stream, _) = match result {
                        Err(e) if e.kind() == ErrorKind::ConnectionAborted => continue,
                        result => result?,
                    };
                    self.directory.checked()?;
                    let sender = sender.clone();
                    let key = self.endpoint.key;
                    pending.spawn(async move {
                        let _ = timeout(HANDOFF_TIMEOUT, receive(stream, &key, sender)).await;
                    });
                }
            }
        }
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        let _ = self.socket.remove(&self.endpoint.path, &self.directory);
    }
}

async fn receive(
    mut stream: UnixStream,
    key: &[u8; 32],
    sender: watch::Sender<()>,
) -> io::Result<()> {
    verify_peer(&stream, uid())?;
    stream.write_all(key).await?;
    expect(&mut stream, ACTIVATE).await?;
    expect(&mut stream, key).await?;
    sender.send(()).map_err(|_| ErrorKind::BrokenPipe)?;
    stream.write_all(ACCEPTED).await
}

async fn expect<const N: usize>(stream: &mut UnixStream, expected: &[u8; N]) -> io::Result<()> {
    let mut bytes = [0; N];
    stream.read_exact(&mut bytes).await?;
    if &bytes != expected {
        return Err(ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

fn verify_peer(stream: &UnixStream, expected_uid: u32) -> io::Result<()> {
    if stream.peer_cred()?.uid() != expected_uid {
        return Err(ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
struct SocketId {
    device: u64,
    inode: u64,
}

impl SocketId {
    fn at(path: &Path) -> io::Result<Self> {
        let meta = path.symlink_metadata()?;
        if !meta.file_type().is_socket() || meta.uid() != uid() || meta.nlink() != 1 {
            return Err(ErrorKind::PermissionDenied.into());
        }
        Ok(Self {
            device: meta.dev(),
            inode: meta.ino(),
        })
    }

    fn remove(&self, path: &Path, directory: &Directory) -> Result<()> {
        directory.checked()?;
        ensure!(Self::at(path)? == *self, "The activation socket changed");
        Ok(fs::remove_file(path)?)
    }
}

unsafe extern "C" {
    fn confstr(name: i32, buffer: *mut c_char, size: usize) -> usize;
    fn geteuid() -> u32;
    fn CC_SHA256(data: *const u8, len: u32, result: *mut u8) -> *mut u8;
}

fn private_temp() -> Result<PathBuf> {
    const CS_DARWIN_USER_TEMP_DIR: i32 = 65537;
    let mut bytes = [0u8; 1024];
    let buffer = bytes.as_mut_ptr().cast();
    let length = unsafe { confstr(CS_DARWIN_USER_TEMP_DIR, buffer, bytes.len()) };
    let value = bytes
        .get(..length)
        .and_then(|s| CStr::from_bytes_with_nul(s).ok())
        .context("Missing macOS temporary directory")?;
    let path = Path::new(OsStr::from_bytes(value.to_bytes()));
    let path = desktop_core::profile_path::profile_directory(path)?;
    let meta = path.symlink_metadata()?;
    ensure!(
        meta.is_dir() && meta.uid() == uid() && meta.mode() & 0o077 == 0,
        "Expected a private macOS temporary directory"
    );
    Ok(path)
}

fn uid() -> u32 {
    unsafe { geteuid() }
}

fn digest(input: &[u8]) -> Result<[u8; 32]> {
    let mut key = [0; 32];
    let len = input.len().try_into()?;
    let result = unsafe { CC_SHA256(input.as_ptr(), len, key.as_mut_ptr()) };
    ensure!(!result.is_null(), "Could not identify the desktop profile");
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    struct Fixture {
        directory: Directory,
        bundle: Bundle,
        endpoint: Endpoint,
        _temp: tempfile::TempDir,
    }

    impl Fixture {
        async fn new() -> Result<Self> {
            let temp = tempfile::Builder::new()
                .prefix("a")
                .rand_bytes(5)
                .tempdir_in(private_temp()?)?;
            let bundle = Bundle {
                id: "dev.codevisor.test".into(),
                temp: temp.path().into(),
            };
            let (profile, writer) = Profile::open(temp.path().join("p".repeat(150)))?;
            let endpoint = bundle.endpoint(&profile.dir)?;
            let directory = profile.directory.clone();
            drop(profile);
            writer.finish().await;
            Ok(Self {
                directory,
                bundle,
                endpoint,
                _temp: temp,
            })
        }

        async fn bind(&self) -> Result<Listener> {
            self.bundle.bind(self.directory.clone()).await
        }
    }

    #[tokio::test]
    async fn a_starting_shell_handles_early_and_concurrent_launches() -> Result<()> {
        let fixture = Fixture::new().await?;
        let endpoint = &fixture.endpoint;
        let (sender, mut inbox) = watch::channel(());
        let launches = async {
            endpoint.activate().await?;
            assert!(inbox.has_changed()?);
            inbox.changed().await?;
            let _stalled = endpoint.connect().await?;
            tokio::try_join!(endpoint.activate(), endpoint.activate())?;
            assert!(inbox.has_changed()?);
            drop(inbox);
            Ok::<_, anyhow::Error>(())
        };
        let owner = async { fixture.bind().await?.run(sender).await };
        tokio::try_join!(biased; launches, owner)?;
        assert!(!endpoint.path.try_exists()?);
        Ok(())
    }

    #[tokio::test]
    async fn only_the_locked_owner_can_reclaim_a_refused_socket() -> Result<()> {
        let fixture = Fixture::new().await?;
        let endpoint = &fixture.endpoint;
        drop(UnixListener::bind(&endpoint.path)?);
        let stale = SocketId::at(&endpoint.path)?;
        assert_eq!(
            endpoint.connect().await.unwrap_err().kind(),
            ErrorKind::ConnectionRefused
        );
        assert_eq!(SocketId::at(&endpoint.path)?, stale);

        let listener = fixture.bind().await?;
        assert!(fixture.bind().await.is_err());
        assert_eq!(SocketId::at(&endpoint.path)?, listener.socket);
        UnixStream::connect(&endpoint.path).await?;
        drop(listener);
        assert!(!endpoint.path.try_exists()?);

        drop(UnixListener::bind(&endpoint.path)?);
        let lock = fixture.directory.checked()?.join("client.lock");
        fs::rename(&lock, lock.with_extension("old"))?;
        fs::write(lock, b"")?;
        assert!(fixture.bind().await.is_err());
        assert!(SocketId::at(&endpoint.path).is_ok());
        Ok(())
    }

    #[tokio::test]
    async fn neither_bind_nor_shutdown_unlinks_a_foreign_entry() -> Result<()> {
        let fixture = Fixture::new().await?;
        let path = &fixture.endpoint.path;
        fs::write(path, b"untouched")?;
        assert!(fixture.bind().await.is_err());
        assert_eq!(fs::read(path)?, b"untouched");
        fs::rename(path, fixture.bundle.temp.join("file"))?;

        let other = fixture.bundle.temp.join("other");
        drop(UnixListener::bind(&other)?);
        symlink(&other, path)?;
        assert!(fixture.bind().await.is_err());
        assert_eq!(fs::read_link(path)?, other);
        fs::rename(path, fixture.bundle.temp.join("link"))?;

        let listener = fixture.bind().await?;
        fs::rename(path, fixture.bundle.temp.join("original"))?;
        let _replacement = UnixListener::bind(path)?;
        let replacement = SocketId::at(path)?;
        drop(listener);
        assert_eq!(SocketId::at(path)?, replacement);
        Ok(())
    }

    #[tokio::test]
    async fn different_profiles_bundles_and_urls_cannot_activate_the_shell() -> Result<()> {
        let mut fixture = Fixture::new().await?;
        let listener = fixture.bind().await?;
        let endpoint = &fixture.endpoint;
        let root = fixture.directory.checked()?;
        let profile = fixture.bundle.endpoint(&root.with_file_name("other"))?;
        fixture.bundle.id = "dev.codevisor.other".into();
        let bundle = fixture.bundle.endpoint(root)?;
        let (sender, inbox) = watch::channel(());
        let launches = async {
            for mut other in [profile, bundle] {
                assert_ne!(other.path, endpoint.path);
                other.path.clone_from(&endpoint.path);
                assert_eq!(
                    other.activate().await.unwrap_err().kind(),
                    ErrorKind::PermissionDenied
                );
                let mut stream = endpoint.connect().await?;
                stream.write_all(ACTIVATE).await?;
                stream.write_all(&other.key).await?;
                assert!(stream.read_u8().await.is_err());
            }
            let mut stream = endpoint.connect().await?;
            assert_eq!(
                verify_peer(&stream, uid().wrapping_add(1))
                    .unwrap_err()
                    .kind(),
                ErrorKind::PermissionDenied
            );
            stream
                .write_all(b"codevisor-dev-d45f39c0ae://signed-in")
                .await?;
            assert!(stream.read_u8().await.is_err());
            assert!(!inbox.has_changed()?);
            drop(inbox);
            Ok::<_, anyhow::Error>(())
        };
        tokio::try_join!(launches, listener.run(sender))?;
        Ok(())
    }

    #[tokio::test]
    async fn a_closed_shell_cannot_acknowledge_a_launch() -> Result<()> {
        let fixture = Fixture::new().await?;
        let listener = fixture.bind().await?;
        let (sender, inbox) = watch::channel(());
        drop(inbox);
        let owner = async {
            let (stream, _) = listener.incoming.accept().await?;
            receive(stream, &listener.endpoint.key, sender).await
        };
        let (sent, received) = tokio::join!(fixture.endpoint.activate(), owner);
        assert!(sent.is_err());
        assert_eq!(received.unwrap_err().kind(), ErrorKind::BrokenPipe);
        Ok(())
    }
}
