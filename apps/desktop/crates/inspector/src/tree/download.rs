use super::{Entry, Tree};
use crate::{paths, transfer};
use anyhow::{Context as _, Result};
use desktop_core::Client;
use desktop_ui::run;
use gpui::{Context, PathPromptOptions};
use std::{path::PathBuf, sync::Arc};

struct Download {
    url: String,
    name: String,
}

impl Download {
    fn for_entry(entry: &Entry) -> Self {
        let (resource, name) = if entry.is_directory {
            ("archive", format!("{}.tar", entry.name))
        } else {
            ("file", entry.name.clone())
        };
        Self {
            url: paths::fs(resource, &entry.path),
            name,
        }
    }

    async fn save(self, client: Client, directory: PathBuf) -> Result<PathBuf> {
        let staged = transfer::stage(client, self.url, directory.clone()).await?;
        tokio::task::spawn_blocking(move || transfer::place(staged, &directory, &self.name)).await?
    }
}

async fn download_all(
    client: Client,
    entries: Vec<Arc<Entry>>,
    directory: PathBuf,
) -> Result<PathBuf> {
    let mut first = None;
    for (index, entry) in entries.iter().enumerate() {
        let item = Download::for_entry(entry);
        let saved = item
            .save(client.clone(), directory.clone())
            .await
            .map_err(|error| {
                anyhow::anyhow!(
                    "Downloaded {index} of {} items. Couldn’t save “{}”. {error}",
                    entries.len(),
                    entry.name
                )
            })?;
        first.get_or_insert(saved);
    }
    first.context("Select files to download.")
}

impl Tree {
    pub(super) fn download(&mut self, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        let entries = self.model.selected_roots();
        match entries.as_slice() {
            [] => {}
            [entry] => {
                let item = Download::for_entry(entry);
                transfer::download(
                    self.client.clone(),
                    item.url,
                    &item.name,
                    cx,
                    |tree, result, cx| {
                        tree.message = match result {
                            Ok(Some(path)) => {
                                cx.reveal_path(&path);
                                let name = path.file_name().unwrap_or_default().to_string_lossy();
                                Some(format!("Saved {name}"))
                            }
                            Ok(None) => None,
                            Err(error) => Some(error.to_string()),
                        };
                    },
                );
            }
            _ => self.choose_download_folder(entries, cx),
        }
    }

    fn choose_download_folder(&mut self, entries: Vec<Arc<Entry>>, cx: &mut Context<Self>) {
        self.busy = true;
        self.message = None;
        cx.notify();
        let selected = desktop_ui::prompt_for_paths(
            cx,
            PathPromptOptions {
                files: false,
                directories: true,
                multiple: false,
                prompt: Some("Download Here".into()),
            },
        );
        cx.spawn(async move |weak, cx| {
            let result = selected.await;
            let _ = weak.update(cx, |tree, cx| {
                tree.busy = false;
                match result {
                    Ok(Ok(Some(mut paths))) if paths.len() == 1 => {
                        tree.download_to(entries, paths.remove(0), cx);
                    }
                    Ok(Err(error)) => tree.message = Some(error.to_string()),
                    _ => {}
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn download_to(
        &mut self,
        entries: Vec<Arc<Entry>>,
        directory: PathBuf,
        cx: &mut Context<Self>,
    ) {
        if !self.check_selection(&entries) {
            return;
        }
        self.busy = true;
        let count = entries.len();
        run(
            cx,
            download_all(self.client.clone(), entries, directory),
            move |tree, result, cx| {
                tree.busy = false;
                tree.message = Some(match result {
                    Ok(first) => {
                        cx.reveal_path(&first);
                        format!("Downloaded {count} items.")
                    }
                    Err(error) => error.to_string(),
                });
            },
        )
        .detach();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tree::{Listing, Model};

    #[test]
    fn download_uses_the_selected_roots_in_order_with_independent_names_and_routes() {
        let mut model = Model::new("/repo".into());
        let root: Listing = serde_json::from_str(
            r#"{"entries":[
            {"name":"a","path":"/repo/a","isDirectory":true},
            {"name":"b","path":"/repo/b","isDirectory":true},
            {"name":"c & d","path":"/repo/c & d","isDirectory":true}
        ]}"#,
        )
        .unwrap();
        model.list("/repo".into(), root);
        for folder in ["a", "b", "c & d"] {
            let path = format!("/repo/{folder}");
            model.open.insert(path.clone());
            model.list(
                path.clone(),
                Listing {
                    path: Some(path.clone()),
                    entries: vec![Entry {
                        path: format!("{path}/same.txt"),
                        name: "same.txt".into(),
                        is_directory: false,
                        is_symbolic_link: false,
                    }],
                    skipped_directories: 0,
                    truncated: false,
                },
            );
        }
        for index in [5, 4, 3, 1] {
            model.select(index, false, true);
        }
        model.select_context(3);
        let items = model
            .selected_roots()
            .into_iter()
            .map(|entry| Download::for_entry(&entry))
            .collect::<Vec<_>>();
        let pairs = items
            .iter()
            .map(|item| (item.name.as_str(), item.url.as_str()))
            .collect::<Vec<_>>();
        assert_eq!(
            pairs,
            [
                ("same.txt", "/v1/fs/file?path=%2Frepo%2Fa%2Fsame.txt"),
                ("same.txt", "/v1/fs/file?path=%2Frepo%2Fb%2Fsame.txt"),
                ("c & d.tar", "/v1/fs/archive?path=%2Frepo%2Fc%20%26%20d"),
            ]
        );
        model.select_context(0);
        assert_eq!(model.single(), Some("/repo/a"));
    }
}
