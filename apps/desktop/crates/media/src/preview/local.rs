use super::{Kind, video};
use anyhow::{Context, Result, ensure};
use std::{
    io::{Read, Write},
    path::Path,
};
use tempfile::{Builder, TempPath};
use url::Url;

pub(crate) struct File {
    pub path: TempPath,
    player: Option<TempPath>,
}

impl File {
    pub fn prepare(path: TempPath, kind: Kind) -> Result<Self> {
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .context("Missing filename")?;
        ensure!(
            name.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'.'))
                && Kind::binary(name) == Some(kind),
            "Unexpected preview type"
        );
        let player = match kind {
            Kind::Audio | Kind::Video => {
                let extension = crate::paths::extension(name);
                let file = std::fs::File::open(&path).context("Couldn’t open this media file.")?;
                if kind == Kind::Video {
                    video::validate(file, &extension)
                        .context("This video can’t be played here.")?;
                } else {
                    video::validate_audio(file, &extension)
                        .context("This audio can’t be played here.")?;
                }
                let tag = if kind == Kind::Audio {
                    "audio"
                } else {
                    "video"
                };
                let mut page = Builder::new()
                    .prefix("codevisor-")
                    .suffix(".html")
                    .tempfile_in(path.parent().context("Missing preview folder")?)
                    .context("Couldn’t prepare the media player.")?;
                let script = include_str!("player.js");
                write!(
                    page,
                    r#"<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; media-src file:; style-src 'unsafe-inline'; script-src 'sha256-8tlL44a/EYyhsrMF94SRW+jAyKtfXbrHSpeGyKILabY='">
<style>
body{{margin:0;background:#111;color:#eee;font:16px/1.5 system-ui;display:grid;place-items:center;height:100vh}}
video{{width:100%;height:100vh;object-fit:contain}}audio{{width:min(480px,92%)}}
p{{max-width:32em;text-align:center;padding:1em}}span{{color:#bbb;font-size:.9em}}
</style>
<{tag} controls playsinline preload="metadata" src="{name}"></{tag}>
<p role="status" hidden>Couldn’t play this file here.<br><span>Try Play in System Player. A required codec may be unavailable.</span></p>
<script>{script}</script>"#
                ).context("Couldn’t prepare the media player.")?;
                Some(page.into_temp_path())
            }
            Kind::Pdf => {
                let mut signature = [0; 5];
                std::fs::File::open(&path)?.read_exact(&mut signature)?;
                ensure!(&signature == b"%PDF-", "Couldn’t open this PDF.");
                None
            }
            Kind::QuickLook => None,
            _ => anyhow::bail!("Unexpected preview type"),
        };
        Ok(Self { path, player })
    }

    pub fn location(&self) -> Option<Url> {
        let page: &Path = self.player.as_ref().unwrap_or(&self.path);
        Url::from_file_path(page).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_local_documents_are_opened_with_their_original_type() {
        let staged = |extension: &str| {
            Builder::new()
                .suffix(extension)
                .tempfile()
                .unwrap()
                .into_temp_path()
        };
        assert!(File::prepare(staged(".exe"), Kind::QuickLook).is_err());
        assert!(File::prepare(staged(".html"), Kind::Video).is_err());
        assert!(File::prepare(staged(".mp3"), Kind::Video).is_err());
        let pdf = staged(".pdf");
        std::fs::write(&pdf, b"<html>").unwrap();
        assert!(File::prepare(pdf, Kind::Pdf).is_err());
        let pdf = staged(".pdf");
        std::fs::write(&pdf, b"%PDF-1.7").unwrap();
        let document = File::prepare(pdf, Kind::Pdf).unwrap();
        assert_eq!(
            document.location().unwrap().to_file_path().unwrap(),
            document.path.to_path_buf()
        );
    }

    #[test]
    fn media_and_its_local_player_share_a_lifetime_and_directory() {
        for (extension, kind) in [(".webm", Kind::Video), (".mp3", Kind::Audio)] {
            let path = Builder::new()
                .suffix(extension)
                .tempfile()
                .unwrap()
                .into_temp_path();
            let media = path.to_path_buf();
            let header = if kind == Kind::Video {
                b"\x1a\x45\xdf\xa3\0\0\0\0\0\0\0\0"
            } else {
                b"ID3\x04\0\0\0\0\0\0\0\0"
            };
            std::fs::write(&media, header).unwrap();
            let file = File::prepare(path, kind).unwrap();
            let page = file.location().unwrap();
            let player = page.to_file_path().unwrap();
            assert_eq!(
                page.join(media.file_name().unwrap().to_str().unwrap())
                    .unwrap()
                    .to_file_path()
                    .unwrap(),
                media
            );
            assert_ne!(player, media);
            let html = std::fs::read_to_string(&player).unwrap();
            assert!(html.contains(r#"role="status" hidden"#));
            assert!(html.contains("default-src 'none'"));
            assert!(!html.contains("autoplay"));
            assert!(html.contains(include_str!("player.js")));
            drop(file);
            assert!(!player.exists());
            assert!(!media.exists());
        }
    }
}
