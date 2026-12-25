use super::{Entry, Tree};
use crate::{paths, transfer};
use anyhow::{Context as _, Result};
use desktop_core::Client;
use desktop_ui::{run, run_in};
use gpui::{Context, PathPromptOptions, Window};
use gpui_component::{WindowExt, notification::Notification};
use std::{path::PathBuf, sync::Arc, time::Duration};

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
    pub(super) fn download(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy || self.form.is_some() {
            return;
        }
        let entries = self.model.selected_roots();
        let Some(first) = entries.first() else {
            return;
        };
        let Some(files) = entries
            .iter()
            .map(|entry| self.workspace_file(entry))
            .collect::<Option<Vec<_>>>()
        else {
            self.transfer_failed("Choose files or folders in the current workspace. Links can’t be downloaded directly.", cx);
            return;
        };
        let Some((id, permits)) =
            self.start_transfer("Downloading", &first.name, entries.len(), cx)
        else {
            return;
        };
        run_in(
            window,
            cx,
            async move {
                let _permit = permits.acquire().await?;
                desktop_media::workspace::download(files).await
            },
            move |tree, result, win, cx| {
                tree.transfers
                    .finish(id, result.as_ref().err().map(ToString::to_string));
                if let Ok(paths) = result {
                    let text = match paths.as_slice() {
                        [] => return,
                        [path] => format!(
                            "Downloaded {}",
                            path.file_name().unwrap_or_default().to_string_lossy()
                        ),
                        _ => format!("Downloaded {} items", paths.len()),
                    };
                    win.push_notification(
                        Notification::success(text)
                            .on_click(move |_, _, cx| cx.reveal_path(&paths[0])),
                        cx,
                    );
                }
            },
        )
        .detach();
    }

    pub(super) fn show_saved(&mut self, label: String, cx: &mut Context<Self>) {
        let clear = cx.spawn(async move |weak, cx| {
            cx.background_executor().timer(Duration::from_secs(6)).await;
            let _ = weak.update(cx, |tree, cx| {
                tree.saved = None;
                cx.notify();
            });
        });
        self.saved = Some((label, clear));
    }

    pub(super) fn save_as(&mut self, cx: &mut Context<Self>) {
        if self.busy || self.form.is_some() {
            return;
        }
        let entries = self.model.selected_roots();
        let Some(first) = entries.first() else { return };
        if entries
            .iter()
            .any(|entry| self.workspace_file(entry).is_none())
        {
            self.transfer_failed("Choose files or folders in this workspace to save.", cx);
            return;
        }
        let Some((id, permits)) = self.start_transfer("Saving", &first.name, entries.len(), cx)
        else {
            return;
        };
        let held = self.transfers.hold_selection();
        let selected = save_destination(&entries, cx);
        cx.spawn(async move |weak, cx| {
            let destination = selected.await;
            let _ = weak.update(cx, |tree, cx| {
                let valid = tree.model.matches_selection(&entries);
                tree.release_selection(held, cx);
                let path = match destination {
                    Ok(Some(path)) if valid => path,
                    Ok(Some(_)) => {
                        tree.transfers.finish(
                            id,
                            Some("The selection changed. Review the files and try again.".into()),
                        );
                        cx.notify();
                        return;
                    }
                    result => {
                        tree.transfers
                            .finish(id, result.err().map(|e| e.to_string()));
                        cx.notify();
                        return;
                    }
                };
                let count = entries.len();
                let client = tree.client.clone();
                let work = async move {
                    let _permit = permits.acquire().await?;
                    client.verify_connection().await?;
                    if let [entry] = entries.as_slice() {
                        transfer::save(client, Download::for_entry(entry).url, path).await
                    } else {
                        download_all(client, entries, path).await
                    }
                };
                run(cx, work, move |tree, result, cx| {
                    tree.transfers
                        .finish(id, result.as_ref().err().map(ToString::to_string));
                    if let Ok(first) = result {
                        cx.reveal_path(&first);
                        let label = if count == 1 {
                            let name = first.file_name().unwrap_or_default().to_string_lossy();
                            format!("Saved {name}")
                        } else {
                            format!("Saved {count} items.")
                        };
                        tree.show_saved(label, cx);
                    }
                })
                .detach();
            });
        })
        .detach();
    }
}

fn save_destination(
    entries: &[Arc<Entry>],
    cx: &mut Context<Tree>,
) -> gpui::Task<Result<Option<PathBuf>>> {
    if let [entry] = entries {
        let name = transfer::suggested_name(&Download::for_entry(entry).name);
        let selection = desktop_ui::prompt_for_new_path(cx, std::path::Path::new("."), &name);
        return cx.spawn(async move |_, _| selection.await?);
    }
    let selection = desktop_ui::prompt_for_paths(
        cx,
        PathPromptOptions {
            files: false,
            directories: true,
            multiple: false,
            prompt: Some("Download Here".into()),
        },
    );
    cx.spawn(async move |_, _| {
        let selected = selection.await??;
        Ok(selected.and_then(|mut paths| (paths.len() == 1).then(|| paths.remove(0))))
    })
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
