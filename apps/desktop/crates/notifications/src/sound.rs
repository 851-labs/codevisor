use super::Profile;
use std::{
    fs::Metadata,
    path::{Component, Path},
};

const IMPORTS: &str = "notification-sounds";
#[cfg(target_os = "macos")]
pub(super) const RECEIPTS: &str = "notification-sound-cache";

impl Profile {
    pub fn sound_file(&self, source: &Path) -> bool {
        if !source.is_absolute() || source.components().any(|part| part == Component::ParentDir) {
            return false;
        }
        let Some(directory) = source.parent() else {
            return false;
        };
        if named(directory, IMPORTS) {
            return directory == self.directory.join(IMPORTS)
                && plain_directory(&self.directory)
                && plain_directory(directory)
                && source
                    .symlink_metadata()
                    .is_ok_and(|meta| meta.is_file() && !redirected(&meta));
        }
        if managed(source) {
            return false;
        }
        let Ok(resolved) = source.canonicalize() else {
            return false;
        };
        !managed(&resolved) && resolved.is_file()
    }
}

fn named(path: &Path, expected: &str) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case(expected))
}

fn managed(path: &Path) -> bool {
    #[cfg(target_os = "macos")]
    if prepared_copy(path) || path.ancestors().skip(1).any(|dir| named(dir, RECEIPTS)) {
        return true;
    }
    path.ancestors().skip(1).any(|dir| named(dir, IMPORTS))
}

#[cfg(target_os = "macos")]
fn prepared_copy(path: &Path) -> bool {
    let Some(directory) = path.parent() else {
        return false;
    };
    let prefix = b"Codevisor-";
    named(directory, "Sounds")
        && directory
            .parent()
            .is_some_and(|parent| named(parent, "Library"))
        && path
            .file_name()
            .and_then(|name| name.as_encoded_bytes().get(..prefix.len()))
            .is_some_and(|name| name.eq_ignore_ascii_case(prefix))
}

fn plain_directory(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|meta| meta.is_dir() && !redirected(&meta))
}

fn redirected(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        if metadata.file_attributes() & REPARSE_POINT != 0 {
            return true;
        }
    }
    metadata.is_symlink()
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use std::{fs, io, os::unix::fs::symlink};

    #[test]
    fn playback_rejects_foreign_and_redirected_copies_but_keeps_legacy_sources() -> io::Result<()> {
        let root = tempfile::tempdir()?;
        let profile = Profile::new(&root.path().join("profile"));
        let imports = profile.directory.join("notification-sounds");
        let other = root.path().join("other/notification-sounds");
        let library = root.path().join("Library/Sounds");
        for directory in [&imports, &other, &library] {
            fs::create_dir_all(directory)?;
        }
        let legacy = root.path().join("original.wav");
        let owned = imports.join("custom.wav");
        let foreign = other.join("custom.wav");
        let prepared = library.join("Codevisor-Rust-copy.wav");
        let alternate_case = library.join("codevisor-other.wav");
        for path in [&legacy, &owned, &foreign, &prepared, &alternate_case] {
            fs::write(path, b"fixture")?;
        }
        assert!(profile.sound_file(&legacy));
        assert!(profile.sound_file(&owned));
        assert!(!profile.sound_file(&foreign));
        assert!(!profile.sound_file(&prepared));
        assert!(!profile.sound_file(&alternate_case));
        let alias = root.path().join("alias.wav");
        symlink(&foreign, &alias)?;
        assert!(!profile.sound_file(&alias));
        fs::remove_file(&owned)?;
        symlink(&foreign, &owned)?;
        assert!(!profile.sound_file(&owned));
        fs::remove_file(&owned)?;
        fs::remove_dir(&imports)?;
        symlink(&other, &imports)?;
        assert!(!profile.sound_file(&owned));
        Ok(())
    }
}
