use super::wave;
use anyhow::{Context as _, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File, Metadata},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU8, Ordering},
    },
};
use tempfile::NamedTempFile;

const DIRECTORY: &str = "notification-sounds";
const MAX_BYTES: u64 = 16 * 1024 * 1024;
const MAX_NAME_BYTES: usize = 96;
const TOO_LARGE: &str = "Choose an audio file of 16 MB or less.";
pub(super) const UNAVAILABLE: &str = "Couldn’t access this profile’s notification sounds.";
const ACTIVE: u8 = 0;
const RESETTING: u8 = 1;
const CLOSED: u8 = 2;

#[derive(Clone)]
pub(super) struct SoundStore {
    directory: PathBuf,
    state: Arc<AtomicU8>,
    io: Arc<Mutex<()>>,
}

impl SoundStore {
    pub fn new(profile: &Path) -> Self {
        let root = std::path::absolute(profile).unwrap_or_else(|_| profile.to_owned());
        Self {
            directory: root.join(DIRECTORY),
            state: Arc::new(AtomicU8::new(ACTIVE)),
            io: Arc::default(),
        }
    }

    pub fn active(&self) -> bool {
        self.state.load(Ordering::Acquire) == ACTIVE
    }

    pub fn deactivate(&self) {
        self.state.store(CLOSED, Ordering::Release);
    }

    pub async fn import(&self, source: PathBuf) -> Result<String> {
        ensure!(self.active(), UNAVAILABLE);
        let bytes = read_sound(source.clone()).await?;
        let store = self.clone();
        tokio::task::spawn_blocking(move || {
            wave::validate(&bytes)?;
            let _guard = store.io.lock().map_err(|_| anyhow::anyhow!(UNAVAILABLE))?;
            ensure!(store.active(), UNAVAILABLE);
            store.save(&source, &bytes)
        })
        .await?
    }

    pub async fn remove(&self, path: String) -> Result<()> {
        let store = self.clone();
        tokio::task::spawn_blocking(move || {
            let _guard = store.io.lock().map_err(|_| anyhow::anyhow!(UNAVAILABLE))?;
            ensure!(store.active(), UNAVAILABLE);
            store.remove_copy(Path::new(&path))
        })
        .await?
    }

    pub fn reset(&mut self) -> impl Future<Output = Result<()>> + Send + 'static + use<> {
        self.deactivate();
        self.state = Arc::new(AtomicU8::new(RESETTING));
        let store = self.clone();
        async move {
            tokio::task::spawn_blocking(move || {
                let _guard = store.io.lock().map_err(|_| anyhow::anyhow!(UNAVAILABLE))?;
                if store.state.load(Ordering::Acquire) != RESETTING {
                    return Ok(());
                }
                let result = store.clear();
                let _ = store.state.compare_exchange(
                    RESETTING,
                    ACTIVE,
                    Ordering::AcqRel,
                    Ordering::Acquire,
                );
                result
            })
            .await?
        }
    }

    fn save(&self, source: &Path, bytes: &[u8]) -> Result<String> {
        self.check_directory(true)?;
        let names = fs::read_dir(&self.directory)?
            .map(|entry| entry.map(|entry| name(&entry.path()).to_lowercase()))
            .collect::<std::io::Result<HashSet<_>>>()?;
        let base = clean_name(source);
        let mut stem = base.clone();
        let mut counter = 2;
        while names.contains(&stem.to_lowercase()) {
            stem = format!("{base} {counter}");
            counter += 1;
        }

        let digest = fingerprint(&self.directory, &stem, bytes);
        let destination = self.directory.join(format!("{stem}.cv-{digest}.wav"));
        let path = destination.to_str().context(UNAVAILABLE)?.to_owned();
        let mut staged = NamedTempFile::new_in(&self.directory)?;
        staged.write_all(bytes)?;
        staged.as_file().sync_all()?;
        staged.persist_noclobber(destination)?;
        Ok(path)
    }

    fn remove_copy(&self, path: &Path) -> Result<()> {
        let Some((stem, digest)) = managed_name(path) else {
            return Ok(());
        };
        let Some(file) = path.file_name() else {
            return Ok(());
        };
        if self.directory.join(file).as_os_str() != path.as_os_str()
            || !self.check_directory(false)?
        {
            return Ok(());
        }
        let metadata = match path.symlink_metadata() {
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
            metadata => metadata?,
        };
        if redirected(&metadata) || !metadata.is_file() || metadata.len() > MAX_BYTES {
            return Ok(());
        }
        let bytes = read_bounded(path)?;
        if fingerprint(&self.directory, stem, &bytes) == digest {
            fs::remove_file(path)?;
        }
        Ok(())
    }

    fn clear(&self) -> Result<()> {
        if self.check_directory(false)? {
            for entry in fs::read_dir(&self.directory)? {
                self.remove_copy(&entry?.path())?;
            }
        }
        Ok(())
    }

    fn check_directory(&self, create: bool) -> Result<bool> {
        let profile = self.directory.parent().context(UNAVAILABLE)?;
        let metadata = profile.symlink_metadata()?;
        ensure!(
            profile.is_absolute() && !redirected(&metadata) && metadata.is_dir(),
            UNAVAILABLE
        );
        if create
            && let Err(error) = fs::create_dir(&self.directory)
            && error.kind() != ErrorKind::AlreadyExists
        {
            return Err(error.into());
        }
        let metadata = match self.directory.symlink_metadata() {
            Err(error) if !create && error.kind() == ErrorKind::NotFound => return Ok(false),
            metadata => metadata?,
        };
        ensure!(!redirected(&metadata) && metadata.is_dir(), UNAVAILABLE);
        Ok(true)
    }
}

async fn read_sound(source: PathBuf) -> Result<Vec<u8>> {
    let extension = source
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match extension.as_str() {
        "wav" | "wave" => tokio::task::spawn_blocking(move || read_source(&source)).await?,
        #[cfg(target_os = "macos")]
        "aif" | "aiff" | "aifc" | "caf" | "flac" | "au" | "m4a" | "aac" | "mp3" => {
            tokio::task::spawn_blocking(move || {
                let temp = conversion_directory()?;
                let input = temp.path().join(format!("source.{extension}"));
                let output = temp.path().join("sound.wav");
                fs::write(&input, read_source(&source)?)?;
                super::macos::convert(&input, &output)?;
                read_bounded(&output)
            })
            .await?
        }
        #[cfg(target_os = "macos")]
        _ => anyhow::bail!("Choose a supported audio file, such as WAV, AIFF, CAF, MP3 or M4A."),
        #[cfg(target_os = "linux")]
        _ => super::linux::convert(&extension, source).await,
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        _ => anyhow::bail!(wave::INVALID),
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) fn conversion_directory() -> std::io::Result<tempfile::TempDir> {
    use std::os::unix::fs::PermissionsExt;
    tempfile::Builder::new()
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir()
}

pub(super) fn read_source(source: &Path) -> Result<Vec<u8>> {
    ensure!(source.is_absolute(), wave::INVALID);
    let metadata = source.symlink_metadata()?;
    ensure!(!redirected(&metadata) && metadata.is_file(), wave::INVALID);
    ensure!(metadata.len() > 0, wave::EMPTY);
    ensure!(metadata.len() <= MAX_BYTES, TOO_LARGE);
    read_bounded(source)
}

pub(super) fn read_bounded(path: &Path) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    File::open(path)?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 <= MAX_BYTES, TOO_LARGE);
    Ok(bytes)
}

fn redirected(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    metadata.is_symlink()
}

fn fingerprint(directory: &Path, stem: &str, bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let hash = Sha256::new()
        .chain_update(directory.as_os_str().as_encoded_bytes())
        .chain_update([0])
        .chain_update(stem.as_bytes())
        .chain_update([0])
        .chain_update(bytes)
        .finalize();
    let mut value = String::with_capacity(64);
    for byte in hash {
        write!(value, "{byte:02x}").unwrap();
    }
    value
}

fn managed_name(path: &Path) -> Option<(&str, &str)> {
    if path.parent()?.file_name()? != DIRECTORY || path.extension()? != "wav" {
        return None;
    }
    let (name, hash) = path.file_stem()?.to_str()?.rsplit_once(".cv-")?;
    (!name.is_empty() && hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
        .then_some((name, hash))
}

pub(super) fn name(path: &Path) -> String {
    if let Some((name, _)) = managed_name(path) {
        return name.to_owned();
    }
    path.file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

fn clean_name(path: &Path) -> String {
    let mut name = name(path);
    name.retain(|ch| !ch.is_control() && !r#"<>:"/\|?*"#.contains(ch));
    name.truncate(name.floor_char_boundary(MAX_NAME_BYTES));
    let name = name.trim_matches(|ch: char| ch.is_whitespace() || ch == '.');
    if name.is_empty() {
        "Sound".to_owned()
    } else {
        name.to_owned()
    }
}

pub(super) fn import_failure(error: &anyhow::Error) -> &'static str {
    error
        .downcast_ref::<&'static str>()
        .copied()
        .unwrap_or("Couldn’t copy this sound. Check the file and try again.")
}
