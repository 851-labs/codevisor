use super::{ChatKey, Profile, sound::RECEIPTS};
use std::{
    fs::{self, File, Metadata},
    io::{self, ErrorKind, Read, Write},
    os::unix::fs::MetadataExt,
    path::{Component, Path, PathBuf},
};
use tempfile::NamedTempFile;
use uuid::Uuid;

const RECEIPT_SUFFIX: &str = ".receipt";
const MAX_BYTES: u64 = 16 * 1024 * 1024;
const MAX_RECEIPT_BYTES: u64 = 8192;

pub(super) struct PreparedSounds {
    prefix: String,
    receipts: PathBuf,
    library: PathBuf,
}

struct Receipt {
    name: String,
    source: String,
    original: String,
    copy: String,
}

impl Receipt {
    fn read(path: &Path, name: &str, owner: &str) -> io::Result<Option<Self>> {
        let mut bytes = Vec::new();
        File::open(path)?
            .take(MAX_RECEIPT_BYTES + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_RECEIPT_BYTES {
            return Ok(None);
        }
        Ok(Self::parse(&bytes, name, owner))
    }

    fn parse(data: &[u8], name: &str, owner: &str) -> Option<Self> {
        let mut lines = std::str::from_utf8(data).ok()?.splitn(4, '\n');
        if lines.next()? != owner {
            return None;
        }
        let copy = lines.next()?;
        let original = lines.next()?;
        let source = lines.next()?;
        if !valid_identity(copy) || !valid_identity(original) || !Path::new(source).is_absolute() {
            return None;
        }
        Some(Self {
            name: name.to_owned(),
            source: source.into(),
            original: original.into(),
            copy: copy.into(),
        })
    }
}

impl PreparedSounds {
    pub fn new(profile: &Profile, library: PathBuf) -> Self {
        Self {
            prefix: format!("Codevisor-Rust-{}-", profile.id.token()),
            receipts: profile.directory.join(RECEIPTS),
            library,
        }
    }

    pub fn prepare(&self, source: &str, chat: Option<ChatKey>) -> io::Result<String> {
        let path = Path::new(source);
        let extension = extension(path).ok_or(ErrorKind::InvalidInput)?;
        if !path.is_absolute() {
            return Err(ErrorKind::InvalidInput.into());
        }
        let metadata = path.symlink_metadata()?;
        if !metadata.is_file() || !(1..=MAX_BYTES).contains(&metadata.len()) {
            return Err(ErrorKind::InvalidInput.into());
        }
        let original = identity(&metadata);
        let scope = match chat {
            Some(chat) => format!("{}{:032x}-", self.prefix, chat.machine),
            None => format!("{}test-", self.prefix),
        };
        directory(&self.receipts, true)?;
        directory(&self.library, true)?;
        for receipt in self.entries(&scope)? {
            if receipt.source != source {
                continue;
            }
            if receipt.original == original && self.owns_copy(&receipt)? {
                return Ok(receipt.name);
            }
            self.remove(&receipt)?;
        }

        let mut staged = NamedTempFile::new_in(&self.library)?;
        let mut file = File::open(path)?.take(MAX_BYTES + 1);
        if io::copy(&mut file, &mut staged)? != metadata.len()
            || identity(&file.get_ref().metadata()?) != original
        {
            return Err(ErrorKind::InvalidData.into());
        }
        let name = format!("{scope}{}.{extension}", Uuid::new_v4());
        let copy = identity(&staged.as_file().metadata()?);
        let owner = self.owner()?;
        let mut receipt = NamedTempFile::new_in(&self.receipts)?;
        write!(receipt, "{owner}\n{copy}\n{original}\n{source}")?;
        if receipt.as_file().metadata()?.len() > MAX_RECEIPT_BYTES {
            return Err(ErrorKind::InvalidInput.into());
        }
        let marker = self.receipts.join(format!("{name}{RECEIPT_SUFFIX}"));
        receipt.persist_noclobber(&marker)?;
        if let Err(error) = staged.persist_noclobber(self.library.join(&name)) {
            let _ = fs::remove_file(marker);
            return Err(error.error);
        }
        Ok(name)
    }

    pub fn forget(&self, source: Option<&str>) -> io::Result<()> {
        if !directory(&self.receipts, false)? {
            return Ok(());
        }
        directory(&self.library, false)?;
        for receipt in self.entries(&self.prefix)? {
            if source.is_none_or(|path| path == receipt.source) {
                self.remove(&receipt)?;
            }
        }
        Ok(())
    }

    fn owner(&self) -> io::Result<String> {
        let metadata = self.receipts.symlink_metadata()?;
        if !metadata.is_dir() {
            return Err(ErrorKind::InvalidInput.into());
        }
        Ok(format!("{}:{}", metadata.dev(), metadata.ino()))
    }

    fn entries(&self, scope: &str) -> io::Result<Vec<Receipt>> {
        let owner = self.owner()?;
        let mut receipts = Vec::new();
        for entry in fs::read_dir(&self.receipts)? {
            let entry = entry?;
            let file_name = entry.file_name();
            let Some(name) = file_name
                .to_str()
                .and_then(|file| file.strip_suffix(RECEIPT_SUFFIX))
            else {
                continue;
            };
            if !name.starts_with(scope)
                || !valid_name(name, &self.prefix)
                || !entry.file_type()?.is_file()
            {
                continue;
            }
            if let Some(receipt) = Receipt::read(&entry.path(), name, &owner)? {
                receipts.push(receipt);
            }
        }
        Ok(receipts)
    }

    fn owns_copy(&self, receipt: &Receipt) -> io::Result<bool> {
        match self.library.join(&receipt.name).symlink_metadata() {
            Ok(meta) => Ok(meta.is_file() && identity(&meta) == receipt.copy),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error),
        }
    }

    fn remove(&self, receipt: &Receipt) -> io::Result<()> {
        if self.owns_copy(receipt)? {
            fs::remove_file(self.library.join(&receipt.name))?;
        }
        fs::remove_file(
            self.receipts
                .join(format!("{}{RECEIPT_SUFFIX}", receipt.name)),
        )
    }
}

fn extension(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    matches!(ext.as_str(), "aif" | "aiff" | "caf" | "wav").then_some(ext)
}

fn valid_name(name: &str, prefix: &str) -> bool {
    let path = Path::new(name);
    let Some(stem) = path.file_stem().and_then(|stem| stem.to_str()) else {
        return false;
    };
    let Some((machine, id)) = stem.strip_prefix(prefix).and_then(|s| s.split_once('-')) else {
        return false;
    };
    let chat = machine.len() == 32 && machine.bytes().all(|b| b.is_ascii_hexdigit());
    (chat || machine == "test") && extension(path).is_some() && Uuid::try_parse(id).is_ok()
}

fn identity(meta: &Metadata) -> String {
    format!(
        "{}:{}:{}:{}:{}",
        meta.dev(),
        meta.ino(),
        meta.len(),
        meta.mtime(),
        meta.mtime_nsec()
    )
}

fn valid_identity(value: &str) -> bool {
    let mut fields = value.split(':');
    (0..5).all(|_| {
        fields
            .next()
            .is_some_and(|part| part.parse::<i128>().is_ok())
    }) && fields.next().is_none()
}

fn directory(path: &Path, create: bool) -> io::Result<bool> {
    if !path.is_absolute() || path.components().any(|part| part == Component::ParentDir) {
        return Err(ErrorKind::InvalidInput.into());
    }
    let parent = path.parent().ok_or(ErrorKind::InvalidInput)?;
    if !parent.symlink_metadata()?.is_dir() {
        return Err(ErrorKind::InvalidInput.into());
    }
    if create
        && let Err(error) = fs::create_dir(path)
        && error.kind() != ErrorKind::AlreadyExists
    {
        return Err(error);
    }
    match path.symlink_metadata() {
        Ok(meta) if meta.is_dir() => Ok(true),
        Ok(_) => Err(ErrorKind::InvalidInput.into()),
        Err(error) if !create && error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn preparation_uses_distinct_names_and_refreshes_only_the_changed_source() -> io::Result<()> {
        let profile = tempfile::tempdir()?;
        let library = profile.path().join("Sounds");
        let cache = PreparedSounds::new(&Profile::new(profile.path()), library.clone());
        let source = profile.path().join("Chime (1).WAV");
        let collision = profile.path().join("Chime--1-.wav");
        fs::write(&source, b"one")?;
        fs::write(&collision, b"different")?;
        let path = source.to_str().unwrap();
        let name = cache.prepare(path, None)?;
        let other = cache.prepare(collision.to_str().unwrap(), None)?;
        assert_ne!(name, other);
        assert!(name.starts_with("Codevisor-Rust-") && name.ends_with(".wav"));
        assert_eq!(fs::read(library.join(&name))?, b"one");
        assert_eq!(cache.prepare(path, None)?, name);
        fs::write(&source, b"second")?;
        let refreshed = cache.prepare(path, None)?;
        assert!(!library.join(name).exists());
        assert_eq!(fs::read(library.join(&refreshed))?, b"second");
        cache.forget(Some(path))?;
        assert!(!library.join(refreshed).exists());
        assert_eq!(fs::read(library.join(other))?, b"different");
        let unsupported = profile.path().join("other.mp3");
        fs::write(&unsupported, b"unsupported")?;
        assert!(cache.prepare(unsupported.to_str().unwrap(), None).is_err());
        Ok(())
    }

    #[test]
    fn each_machine_and_test_has_its_own_copy_until_the_profile_forgets_the_source()
    -> io::Result<()> {
        let root = tempfile::tempdir()?;
        let profile = Profile::new(root.path());
        let library = root.path().join("Sounds");
        let cache = PreparedSounds::new(&profile, library.clone());
        let source = root.path().join("Sound.wav");
        fs::write(&source, b"first")?;
        let path = source.to_str().unwrap();
        let chat = |machine: &str, session: u128| {
            profile
                .id
                .chat(machine, &Uuid::from_u128(session).to_string())
        };
        let first = cache.prepare(path, chat("one", 1))?;
        let second = cache.prepare(path, chat("two", 1))?;
        let test = cache.prepare(path, None)?;
        assert_eq!(cache.prepare(path, chat("one", 2))?, first);
        assert_ne!(first, second);
        assert_ne!(first, test);
        assert_ne!(second, test);
        fs::write(&source, b"updated")?;
        let updated = cache.prepare(path, chat("one", 1))?;
        assert!(!library.join(first).exists());
        assert_eq!(fs::read(library.join(updated))?, b"updated");
        assert_eq!(fs::read(library.join(second))?, b"first");
        assert_eq!(fs::read(library.join(test))?, b"first");
        cache.forget(Some(path))?;
        assert_eq!(fs::read_dir(library)?.count(), 0);
        assert_eq!(fs::read(source)?, b"updated");
        Ok(())
    }

    #[test]
    fn reset_after_relaunch_clears_only_the_current_profiles_verified_copies() -> io::Result<()> {
        let profile = tempfile::tempdir()?;
        let other = tempfile::tempdir()?;
        let library = profile.path().join("Sounds");
        let cache = PreparedSounds::new(&Profile::new(profile.path()), library.clone());
        let foreign = PreparedSounds::new(&Profile::new(other.path()), library.clone());
        let source = profile.path().join("Ping.wav");
        fs::write(&source, b"original")?;
        let source = source.to_str().unwrap();
        let owned = library.join(cache.prepare(source, None)?);
        let unrelated = library.join(foreign.prepare(source, None)?);
        for record in fs::read_dir(&foreign.receipts)? {
            let record = record?;
            fs::copy(record.path(), cache.receipts.join(record.file_name()))?;
        }
        let legacy = library.join("Codevisor-Rust-Ping.wav");
        fs::write(&legacy, b"legacy")?;
        let changed = profile.path().join("Bell.wav");
        fs::write(&changed, b"first")?;
        let replaced = library.join(cache.prepare(changed.to_str().unwrap(), None)?);
        fs::write(&replaced, b"replacement")?;

        PreparedSounds::new(&Profile::new(profile.path()), library).forget(None)?;
        assert!(!owned.exists());
        assert_eq!(fs::read(source)?, b"original");
        assert_eq!(fs::read(unrelated)?, b"original");
        assert_eq!(fs::read(legacy)?, b"legacy");
        assert_eq!(fs::read(replaced)?, b"replacement");
        Ok(())
    }

    #[test]
    fn redirected_libraries_and_substituted_links_never_authorize_deletion() -> io::Result<()> {
        let profile = tempfile::tempdir()?;
        let library = profile.path().join("Sounds");
        let cache = PreparedSounds::new(&Profile::new(profile.path()), library.clone());
        let source = profile.path().join("Ping.wav");
        fs::write(&source, b"original")?;
        let path = source.to_str().unwrap();
        symlink(profile.path(), &library)?;
        assert!(cache.prepare(path, None).is_err());
        fs::remove_file(&library)?;
        let copy = library.join(cache.prepare(path, None)?);
        fs::remove_file(&copy)?;
        symlink(&source, &copy)?;
        cache.forget(None)?;
        assert!(copy.is_symlink());
        assert_eq!(fs::read(source)?, b"original");
        Ok(())
    }
}
