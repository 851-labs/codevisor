use std::sync::{Arc, Weak};

use anyhow::{Context, Result, ensure};
use reqwest::{Method, StatusCode};
use tokio::io::{AsyncWrite, AsyncWriteExt};

use crate::{Client, download_name::is_portable_component, segment};

pub fn is_model_extension(extension: &str) -> bool {
    const FORMATS: [&str; 11] = [
        "glb", "gltf", "obj", "stl", "ply", "fbx", "usd", "usda", "usdc", "usdz", "3mf",
    ];
    FORMATS.iter().any(|s| extension.eq_ignore_ascii_case(s))
}

#[derive(Clone)]
pub struct WorkspaceFile {
    origin: Weak<Client>,
    path: String,
    name: String,
    directory: bool,
}

impl WorkspaceFile {
    pub fn new(source: &Arc<Client>, path: &str, name: &str, directory: bool) -> Option<Self> {
        source.verified_server_id()?;
        if !valid_entry(path, name) {
            return None;
        }
        Some(Self {
            origin: Arc::downgrade(source),
            path: path.to_owned(),
            name: name.to_owned(),
            directory,
        })
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn is_directory(&self) -> bool {
        self.directory
    }

    pub fn path_on(&self, target: &Client) -> Option<&str> {
        let origin = self.origin.upgrade()?;
        (origin.connection_id() == target.connection_id()).then_some(&self.path)
    }

    pub fn available(&self) -> bool {
        self.origin.strong_count() != 0
    }

    pub fn attachable(&self) -> Result<()> {
        ensure!(
            self.available(),
            "The file source changed. Drag the file again."
        );
        ensure!(
            !self.directory,
            "Choose a file to attach, or compress the folder first."
        );
        ensure!(
            is_portable_component(&self.name),
            "Choose a file with a valid name."
        );
        Ok(())
    }

    pub async fn write_to(&self, mut output: impl AsyncWrite + Unpin, limit: u64) -> Result<u64> {
        let client = self
            .origin
            .upgrade()
            .context("The file source changed.")?
            .as_ref()
            .clone();
        client
            .verify_connection()
            .await
            .context("Couldn’t verify the file source.")?;
        ensure!(self.available(), "The file source changed.");
        let resource = if self.directory { "archive" } else { "file" };
        let url = format!("/v1/fs/{resource}?path={}", segment(&self.path));
        let mut response = client
            .request(Method::GET, &url)?
            .send()
            .await
            .map_err(|error| error.without_url())?;
        ensure!(
            response.status() == StatusCode::OK,
            "Couldn’t read the workspace file ({}).",
            response.status()
        );
        let size = response.content_length();
        let mut bytes = Transfer::new(limit, size)?;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|error| error.without_url())?
        {
            ensure!(self.available(), "The file source changed.");
            bytes.accept(chunk.len() as u64)?;
            output.write_all(&chunk).await?;
        }
        let size = bytes.finish()?;
        output.flush().await?;
        client
            .verify_connection()
            .await
            .context("Couldn’t verify the file source.")?;
        ensure!(self.available(), "The file source changed.");
        Ok(size)
    }
}

fn valid_entry(path: &str, name: &str) -> bool {
    let windows = path.starts_with(r"\\")
        || matches!(
            path.as_bytes(), [letter, b':', b'/' | b'\\', ..] if letter.is_ascii_alphabetic()
        );
    if (!windows && !path.starts_with('/')) || path.chars().any(char::is_control) {
        return false;
    }
    let mut components = path.rsplit(|c| c == '/' || windows && c == '\\');
    !name.is_empty()
        && components.next() == Some(name)
        && !matches!(name, "." | "..")
        && !components.any(|part| matches!(part, "." | ".."))
}

struct Transfer {
    limit: u64,
    expected: Option<u64>,
    received: u64,
}

impl Transfer {
    fn new(limit: u64, expected: Option<u64>) -> Result<Self> {
        ensure!(
            expected.is_none_or(|size| size <= limit),
            "This file is too large."
        );
        Ok(Self {
            limit,
            expected,
            received: 0,
        })
    }

    fn accept(&mut self, length: u64) -> Result<()> {
        ensure!(
            length <= self.limit - self.received,
            "This file is too large."
        );
        self.received += length;
        ensure!(
            self.expected.is_none_or(|size| self.received <= size),
            "The file changed during transfer."
        );
        Ok(())
    }

    fn finish(self) -> Result<u64> {
        ensure!(
            self.expected.is_none_or(|size| self.received == size),
            "The file transfer was incomplete."
        );
        Ok(self.received)
    }
}

#[cfg(test)]
mod tests;
