mod source;
#[cfg(test)]
mod tests;

use crate::paths;
use anyhow::{Context, Result, ensure};
use desktop_core::{Client, checked};
use reqwest::Method;
use serde::Deserialize;
use source::Item;
use std::path::PathBuf;
use tokio::task::{JoinSet, spawn_blocking};

const PARALLEL_FILES: usize = 4;

pub struct Upload {
    folder: String,
    items: Vec<Item>,
}

impl Upload {
    pub async fn prepare(files: Vec<PathBuf>, folder: &str) -> Result<Self> {
        let folder = folder.to_owned();
        spawn_blocking(move || Self::scan(files, folder)).await?
    }

    fn scan(files: Vec<PathBuf>, folder: impl Into<String>) -> Result<Self> {
        let folder = folder.into();
        Ok(Self {
            items: source::scan(files, paths::windows(&folder))?,
            folder,
        })
    }

    pub async fn send(self, client: Client) -> Result<usize> {
        let mut destinations: Vec<Option<String>> = Vec::with_capacity(self.items.len());
        let mut transfers = JoinSet::new();
        let mut count = 0;
        for item in self.items {
            let directory = match item.parent {
                Some(index) => destinations
                    .get(index)
                    .and_then(Option::as_ref)
                    .context("Missing upload folder.")?,
                None => {
                    drain(&mut transfers).await?;
                    &self.folder
                }
            };
            let target = paths::absolute(directory, item.name());
            if item.folder() {
                spawn_blocking(move || item.verify()).await??;
                let created = create_folder(&client, &target).await?;
                destinations.push(Some(created));
            } else {
                if transfers.len() == PARALLEL_FILES {
                    finish(&mut transfers).await?;
                }
                transfers.spawn(put(client.clone(), target, item));
                count += 1;
                destinations.push(None);
            }
        }
        drain(&mut transfers).await?;
        Ok(count)
    }
}

async fn drain(transfers: &mut JoinSet<Result<()>>) -> Result<()> {
    while !transfers.is_empty() {
        finish(transfers).await?;
    }
    Ok(())
}

async fn finish(transfers: &mut JoinSet<Result<()>>) -> Result<()> {
    transfers.join_next().await.context("Missing upload.")??
}

async fn put(client: Client, target: String, item: Item) -> Result<()> {
    let file = spawn_blocking(move || item.open()).await??;
    let url = paths::fs("file", &target);
    let response = client
        .request(Method::PUT, &url)?
        .body(tokio::fs::File::from_std(file))
        .send()
        .await?;
    checked(response).await?;
    Ok(())
}

#[derive(Deserialize)]
struct Created {
    path: String,
}

async fn create_folder(client: &Client, target: &str) -> Result<String> {
    let created: Created = client
        .post(
            "/v1/fs/mkdir",
            &serde_json::json!({"path": target, "conflict": "keepBoth"}),
        )
        .await?;
    ensure!(
        kept_both(target, &created.path),
        "The upload destination changed. Check the folder and try again."
    );
    Ok(created.path)
}

fn kept_both(requested: &str, created: &str) -> bool {
    let equal = |a: &str, b: &str| a == b || paths::windows(a) && paths::same_windows_path(a, b);
    equal(requested, created)
        || created.rsplit_once(' ').is_some_and(|(base, suffix)| {
            equal(requested, base)
                && suffix
                    .parse::<u16>()
                    .is_ok_and(|n| (2..=10_000).contains(&n) && n.to_string() == suffix)
        })
}
