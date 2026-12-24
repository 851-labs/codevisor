use crate::ScreenPane;
use anyhow::{Context, Result, ensure};
use desktop_core::{checked, segment};
use desktop_ui::run;
use gpui::Context as ViewContext;
use std::{
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

impl ScreenPane {
    pub(crate) fn screenshot(&mut self, cx: &mut ViewContext<Self>) {
        if self.sim.capturing {
            return;
        }
        let Some(device) = self.device().filter(|d| d.running()) else {
            return;
        };
        let path = format!("/v1/simulators/screenshot?udid={}", segment(&device.udid));
        let client = self.client.clone();
        let stamp = chrono::Local::now()
            .format("%Y-%m-%d at %H.%M.%S")
            .to_string();
        let name = filename(&device.name, &stamp);
        self.sim.capturing = true;
        run(
            cx,
            async move {
                let response =
                    checked(client.request(reqwest::Method::GET, &path)?.send().await?).await?;
                let bytes = png(response).await?;
                tokio::task::spawn_blocking(move || save(&bytes, &name)).await?
            },
            |p, result, cx| {
                p.sim.capturing = false;
                match result {
                    Ok(path) => cx.reveal_path(&path),
                    Err(error) => p.alert = Some(super::message(&error)),
                }
            },
        )
        .detach();
        cx.notify();
    }
}

async fn png(mut response: reqwest::Response) -> Result<Vec<u8>> {
    const LIMIT: usize = 64 * 1024 * 1024;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            chunk.len() <= LIMIT - bytes.len(),
            "The simulator screenshot is too large."
        );
        bytes.extend_from_slice(&chunk);
    }
    ensure!(
        bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.ends_with(b"IEND\xaeB\x60\x82"),
        "The simulator returned an incomplete PNG."
    );
    Ok(bytes)
}

fn filename(device: &str, stamp: &str) -> String {
    let device = device.trim().replace(
        |ch: char| ch.is_control() || r#"<>:"/\|?*"#.contains(ch),
        "-",
    );
    let device = &device[..device.floor_char_boundary(160)];
    format!("Simulator Screenshot - {device} - {stamp}")
}

fn save(bytes: &[u8], name: &str) -> Result<PathBuf> {
    let desktop = dirs::desktop_dir()
        .filter(|p| p.is_dir())
        .or_else(dirs::home_dir)
        .context("Couldn’t find a folder for the screenshot.")?;
    write_to(&desktop, bytes, name)
}

fn write_to(desktop: &Path, bytes: &[u8], name: &str) -> Result<PathBuf> {
    let mut file = tempfile::NamedTempFile::new_in(desktop)?;
    file.write_all(bytes)?;
    for index in 1..=100 {
        let suffix = if index == 1 {
            String::new()
        } else {
            format!(" ({index})")
        };
        let path = desktop.join(format!("{name}{suffix}.png"));
        match file.persist_noclobber(&path) {
            Ok(_) => return Ok(path),
            Err(e) if e.error.kind() == ErrorKind::AlreadyExists => file = e.file,
            Err(e) => return Err(e.error.into()),
        }
    }
    anyhow::bail!("Couldn’t find a unique screenshot name.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concurrent_screenshot_names_never_overwrite_the_previous_file() {
        let temp = tempfile::tempdir().unwrap();
        let first = write_to(temp.path(), b"first", "Screen").unwrap();
        let next = write_to(temp.path(), b"next", "Screen").unwrap();
        assert_eq!(std::fs::read(first).unwrap(), b"first");
        assert_eq!(next, temp.path().join("Screen (2).png"));
        assert_eq!(std::fs::read(next).unwrap(), b"next");
    }

    #[test]
    fn screenshot_names_are_single_portable_components() {
        assert_eq!(
            filename("  Phone/\\:*?  ", "2026-12-21 at 11.00.15"),
            "Simulator Screenshot - Phone----- - 2026-12-21 at 11.00.15"
        );
        assert!(filename(&"📱".repeat(300), "date").len() < 220);
    }
}
