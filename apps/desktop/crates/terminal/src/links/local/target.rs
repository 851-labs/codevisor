use crate::links::unsafe_url_character;
use gpui::App;
use std::{
    fs,
    path::{Path, PathBuf},
};
use url::Url;

#[cfg(test)]
mod tests;

const UNAVAILABLE: &str = "Check that the path still exists and that you have access to it.";
const UNSUPPORTED: &str = "Only regular documents and folders can be opened from terminal links.";

pub(crate) struct Target {
    path: PathBuf,
    editor: Option<Editor>,
}

struct Editor {
    scheme: &'static str,
    line: String,
}

impl Target {
    pub(crate) fn parse(input: &str) -> Option<Self> {
        if input.len() > 2048
            || input.chars().any(unsafe_url_character)
            || input.contains(['?', '#'])
        {
            return None;
        }
        let (scheme, rest) = input.split_once("://")?;
        let (authority, rest) = rest.split_once('/')?;
        let editor = match scheme.to_ascii_lowercase().as_str() {
            "file" if authority.is_empty() || authority.eq_ignore_ascii_case("localhost") => None,
            "vscode" => Some("vscode"),
            "vscode-insiders" => Some("vscode-insiders"),
            "cursor" => Some("cursor"),
            _ => return None,
        };
        if editor.is_some() && authority != "file" {
            return None;
        }
        if rest.starts_with('/') || !valid_escapes(rest) {
            return None;
        }
        let (raw, line) = if editor.is_some() {
            split_line(rest)
        } else {
            (rest, "")
        };
        let url = Url::parse(&format!("file:///{raw}")).ok()?;
        let path: PathBuf = url.to_file_path().ok()?.components().collect();
        let text = path.to_str()?;
        if !path.is_absolute()
            || text
                .chars()
                .any(|c| c != ' ' && c != '\\' && unsafe_url_character(c))
            || !local_path(text)
        {
            return None;
        }
        if editor.is_some() && text.contains(['%', '?', '#']) {
            return None;
        }
        Some(Self {
            path,
            editor: editor.map(|scheme| Editor {
                scheme,
                line: line.to_owned(),
            }),
        })
    }

    pub(super) fn question(&self) -> &'static str {
        match self.editor.as_ref().map(|editor| editor.scheme) {
            Some("cursor") => "Open this local file in Cursor?",
            Some("vscode") => "Open this local file in Visual Studio Code?",
            Some(_) => "Open this local file in Visual Studio Code Insiders?",
            None => "Open this local path in its default application?",
        }
    }

    pub(super) fn description(&self) -> String {
        let line = self
            .editor
            .as_ref()
            .map_or("", |editor| editor.line.as_str());
        format!("{}{}", self.path.display(), line)
    }

    pub(super) fn checked(self) -> Result<Self, &'static str> {
        let metadata = fs::symlink_metadata(&self.path).map_err(|_| UNAVAILABLE)?;
        if redirected(&metadata) {
            return Err(UNSUPPORTED);
        }
        if self.editor.is_some() {
            return metadata.is_file().then_some(self).ok_or(UNSUPPORTED);
        }
        if metadata.is_dir() {
            return ordinary_folder(&self.path)
                .then_some(self)
                .ok_or(UNSUPPORTED);
        }
        if metadata.is_file() && document(&self.path) && !executable(&metadata) {
            return Ok(self);
        }
        Err(UNSUPPORTED)
    }

    fn editor_url(&self) -> Option<String> {
        let editor = self.editor.as_ref()?;
        let url = Url::from_file_path(&self.path).ok()?;
        Some(format!(
            "{}://file{}{}",
            editor.scheme,
            url.path(),
            editor.line
        ))
    }

    pub(super) fn open(self, cx: &App) {
        if self.editor.is_none() {
            cx.open_with_system(&self.path);
        } else if let Some(url) = self.editor_url() {
            cx.open_url(&url);
        }
    }
}

fn split_line(path: &str) -> (&str, &str) {
    let mut rest = path;
    for _ in 0..2 {
        let Some((head, number)) = rest.rsplit_once(':') else {
            break;
        };
        if !number.bytes().all(|c| c.is_ascii_digit())
            || !number.parse::<u32>().is_ok_and(|n| n > 0)
        {
            break;
        }
        rest = head;
    }
    (rest, &path[rest.len()..])
}

fn valid_escapes(raw: &str) -> bool {
    raw.split('%').skip(1).all(|suffix| {
        let Some(hex) = suffix.get(..2) else {
            return false;
        };
        hex.bytes().all(|b| b.is_ascii_hexdigit())
            && !hex.eq_ignore_ascii_case("2f")
            && !hex.eq_ignore_ascii_case("5c")
    })
}

#[cfg(not(windows))]
fn local_path(path: &str) -> bool {
    !path.contains(['\\', ':'])
}

#[cfg(windows)]
fn local_path(path: &str) -> bool {
    let Some((drive, rest)) = path.split_once(':') else {
        return false;
    };
    drive.len() == 1
        && drive.as_bytes()[0].is_ascii_alphabetic()
        && rest.starts_with('\\')
        && !rest.contains([':', '/', '*', '?', '|'])
        && rest.split('\\').all(|name| {
            let stem = name
                .split('.')
                .next()
                .unwrap_or_default()
                .trim_end()
                .to_ascii_uppercase();
            !name.ends_with(['.', ' '])
                && !matches!(
                    stem.as_str(),
                    "AUX" | "PRN" | "CON" | "NUL" | "CONIN$" | "CONOUT$"
                )
                && !["COM", "LPT"].iter().any(|prefix| {
                    stem.strip_prefix(prefix)
                        .is_some_and(|s| s.chars().count() == 1 && s.chars().all(char::is_numeric))
                })
        })
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn document(path: &Path) -> bool {
    matches!(
        extension(path).as_str(),
        "txt"
            | "md"
            | "markdown"
            | "log"
            | "csv"
            | "json"
            | "yaml"
            | "yml"
            | "toml"
            | "rs"
            | "swift"
            | "go"
            | "c"
            | "h"
            | "cpp"
            | "css"
            | "diff"
            | "patch"
            | "pdf"
            | "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "tiff"
            | "heic"
            | "mp3"
            | "m4a"
            | "wav"
            | "mp4"
            | "mov"
            | "webm"
    )
}

fn ordinary_folder(path: &Path) -> bool {
    !matches!(
        extension(path).as_str(),
        "app" | "plugin" | "bundle" | "pkg" | "mpkg" | "action" | "workflow" | "prefpane" | "kext"
    )
}

#[cfg(unix)]
fn executable(metadata: &fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    metadata.permissions().mode() & 0o111 != 0
}

#[cfg(not(unix))]
fn executable(_: &fs::Metadata) -> bool {
    false
}

#[cfg(windows)]
fn redirected(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    metadata.file_attributes() & 0x400 != 0
}

#[cfg(not(windows))]
fn redirected(metadata: &fs::Metadata) -> bool {
    metadata.is_symlink()
}
