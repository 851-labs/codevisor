use crate::privacy;
use std::{
    io,
    path::{Path, PathBuf},
};
use tempfile::{TempDir, TempPath};

const FALLBACK: &str = "download";
const MAX_NAME: usize = 220;

pub fn suggested_name(value: &str) -> String {
    if privacy::sensitive(value) || value.contains("://") {
        return FALLBACK.into();
    }
    let leaf = value
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .trim()
        .trim_end_matches(['.', ' ']);
    if leaf.is_empty() || leaf.len() > MAX_NAME || leaf.chars().any(unsafe_char) {
        return FALLBACK.into();
    }
    let mut name = leaf.replace([':', '*', '?', '"', '<', '>', '|'], "-");
    if name.starts_with('.') {
        name.insert_str(0, FALLBACK);
    }
    if reserved(&name) {
        name.insert_str(0, "download-");
    }
    name
}

fn unsafe_char(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
}

fn reserved(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|n| {
            n.len() == 1 && n.as_bytes()[0].is_ascii_digit() || matches!(n, "¹" | "²" | "³")
        })
}

pub struct Destination {
    _directory: TempDir,
    pub staged: PathBuf,
    pub chosen: PathBuf,
}

impl Destination {
    pub fn prepare(chosen: PathBuf) -> io::Result<Self> {
        let parent = chosen
            .parent()
            .filter(|_| chosen.is_absolute())
            .ok_or_else(|| io::Error::other("Invalid destination"))?;
        let name = chosen
            .file_name()
            .ok_or_else(|| io::Error::other("Missing filename"))?;
        let mut builder = tempfile::Builder::new();
        builder.prefix(".codevisor-");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(std::fs::Permissions::from_mode(0o700));
        }
        let directory = builder.tempdir_in(parent)?;
        let staged = directory.path().join(name);
        Ok(Self {
            _directory: directory,
            staged,
            chosen,
        })
    }

    pub fn publish(self) -> io::Result<(PathBuf, u64)> {
        let info = self.staged.symlink_metadata()?;
        if !info.is_file() {
            return Err(io::Error::other("Missing download"));
        }
        let mut file = TempPath::try_from_path(&self.staged)?;
        for copy in 0..1000 {
            let target = numbered(&self.chosen, copy);
            match file.persist_noclobber(&target) {
                Ok(()) => return Ok((target, info.len())),
                Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => {
                    file = error.path
                }
                Err(error) => return Err(error.error),
            }
        }
        Err(io::Error::other("No unused download name"))
    }
}

fn numbered(path: &Path, copy: usize) -> PathBuf {
    if copy == 0 {
        return path.to_owned();
    }
    let mut name = path.file_stem().unwrap_or_default().to_owned();
    name.push(format!(" ({copy})"));
    if let Some(ext) = path.extension() {
        name.push(".");
        name.push(ext);
    }
    path.with_file_name(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn browser_names_cannot_choose_a_path_hide_the_extension_or_reflect_tokens() {
        for (input, expected) in [
            (r"..\..\reports/annual:summary.pdf", "annual-summary.pdf"),
            ("../.env", "download.env"),
            ("..", "download"),
            ("file\u{202e}fdp.exe", "download"),
            ("NUL.txt", "download-NUL.txt"),
            ("com1.csv.", "download-com1.csv"),
            ("?token=secret", "download"),
            ("https://proxy.localhost:4000/report", "download"),
            ("file\nname", "download"),
            ("résumé.pdf", "résumé.pdf"),
        ] {
            assert_eq!(suggested_name(input), expected);
        }
        assert_eq!(suggested_name(&"a".repeat(256)), "download");
    }

    #[test]
    fn concurrent_saves_never_replace_existing_files_or_expose_partial_data() {
        let dir = tempfile::tempdir().unwrap();
        let chosen = dir.path().join("report.txt");
        let first = Destination::prepare(chosen.clone()).unwrap();
        let second = Destination::prepare(chosen.clone()).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                first
                    .staged
                    .parent()
                    .unwrap()
                    .metadata()
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o077,
                0
            );
        }
        fs::write(&first.staged, b"one").unwrap();
        fs::write(&second.staged, b"second").unwrap();
        assert!(!chosen.exists());
        fs::write(&chosen, b"existing").unwrap();
        assert_eq!(
            second.publish().unwrap(),
            (dir.path().join("report (1).txt"), 6)
        );
        assert_eq!(
            first.publish().unwrap(),
            (dir.path().join("report (2).txt"), 3)
        );
        assert_eq!(fs::read(&chosen).unwrap(), b"existing");
        assert_eq!(
            fs::read(dir.path().join("report (1).txt")).unwrap(),
            b"second"
        );
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 3);
    }

    #[test]
    fn canceled_and_failed_transfers_leave_no_output() {
        let dir = tempfile::tempdir().unwrap();
        let chosen = dir.path().join("file");
        let download = Destination::prepare(chosen.clone()).unwrap();
        fs::write(&download.staged, b"incomplete").unwrap();
        drop(download);
        assert!(Destination::prepare(chosen).unwrap().publish().is_err());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        assert!(Destination::prepare("relative.txt".into()).is_err());
    }
}
