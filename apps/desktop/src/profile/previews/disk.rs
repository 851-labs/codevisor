use super::{Directory, library::MAX_BYTES};
use anyhow::{Result, bail, ensure};
use desktop_core::profile_path::Kind;
use std::{
    fs,
    io::{Read, Write},
    path::PathBuf,
};

const NAME: &str = "chat-previews.v1";
const MAGIC: &[u8] = b"Codevisor Rust Alpha chat previews v1\n";
const SEALED: u8 = 1;
const PURGING: u8 = 2;
const LIMIT: usize = MAX_BYTES + 64;

pub(super) enum Stored {
    Missing,
    Clearing,
    Sealed(Vec<u8>),
}

fn location(directory: &Directory) -> Result<PathBuf> {
    Ok(directory.checked()?.join(NAME))
}

fn open(directory: &Directory) -> Result<Option<(fs::File, u8)>> {
    let path = location(directory)?;
    match Kind::at(&path)? {
        Kind::Missing => return Ok(None),
        Kind::File => (),
        _ => bail!("Invalid preview storage"),
    }
    let mut file = fs::File::open(&path)?;
    ensure!(Kind::of(&file.metadata()?) == Kind::File && Kind::at(&path)? == Kind::File);
    let mut header = [0; MAGIC.len() + 1];
    file.read_exact(&mut header)?;
    let state = header[MAGIC.len()];
    ensure!(
        header.starts_with(MAGIC) && matches!(state, SEALED | PURGING),
        "Unrecognized preview file"
    );
    directory.checked()?;
    Ok(Some((file, state)))
}

pub(super) fn recognized(directory: &Directory) -> Result<bool> {
    Ok(open(directory)?.is_some())
}

pub(in crate::profile) fn preflight(directory: &Directory) -> Result<()> {
    open(directory)?;
    Ok(())
}

pub(super) fn load(directory: &Directory) -> Result<Stored> {
    let Some((file, state)) = open(directory)? else {
        return Ok(Stored::Missing);
    };
    if state == PURGING {
        return Ok(Stored::Clearing);
    }
    let mut contents = Vec::new();
    file.take((LIMIT + 1) as u64).read_to_end(&mut contents)?;
    ensure!(contents.len() <= LIMIT, "Preview file too large");
    directory.checked()?;
    Ok(Stored::Sealed(contents))
}

fn write(directory: &Directory, state: u8, data: &[u8]) -> Result<()> {
    ensure!(data.len() <= LIMIT);
    let mut file = tempfile::NamedTempFile::new_in(directory.checked()?)?;
    file.write_all(MAGIC)?;
    file.write_all(&[state])?;
    file.write_all(data)?;
    file.as_file().sync_all()?;
    let exists = open(directory)?.is_some();
    let path = location(directory)?;
    if exists {
        file.persist(&path)?;
    } else {
        file.persist_noclobber(&path)?;
    }
    Ok(())
}

pub(super) fn save(directory: &Directory, sealed: &[u8]) -> Result<()> {
    write(directory, SEALED, sealed)
}

pub(super) fn provision(directory: &Directory) -> Result<()> {
    if open(directory)?.is_none() {
        write(directory, PURGING, &[])?;
    }
    Ok(())
}

pub(super) fn begin_cleanup(directory: &Directory) -> Result<bool> {
    let Some((_, state)) = open(directory)? else {
        return Ok(false);
    };
    if state != PURGING {
        write(directory, PURGING, &[])?;
    }
    Ok(true)
}

pub(super) fn finish_cleanup(directory: &Directory) -> Result<()> {
    ensure!(matches!(open(directory)?, Some((_, PURGING))));
    fs::remove_file(location(directory)?)?;
    Ok(())
}
