use super::*;
use crate::{clipboard, document::verify_write, transfer};
use serde_json::{Value, json};
use std::path::PathBuf;

#[derive(Clone)]
pub(super) enum Edit {
    File(String),
    Folder(String),
    Rename(String),
}

impl Edit {
    pub(super) fn available(&self, model: &Model) -> bool {
        match self {
            Self::Rename(path) => model.index(path).is_some(),
            Self::File(folder) | Self::Folder(folder) => model.available(folder, true),
        }
    }

    pub fn title(&self) -> &'static str {
        match self {
            Self::File(_) => "New File",
            Self::Folder(_) => "New Folder",
            Self::Rename(_) => "Rename",
        }
    }

    fn request(&self, name: &str) -> anyhow::Result<(String, Value, String)> {
        let name = if matches!(self, Self::Rename(_)) {
            name.trim()
        } else {
            name
        };
        anyhow::ensure!(
            paths::valid_leaf(name),
            "Enter a single file or folder name."
        );
        let folder = match self {
            Self::File(folder) | Self::Folder(folder) => folder,
            Self::Rename(path) => paths::parent(path),
        };
        if paths::windows(folder) {
            anyhow::ensure!(
                !name.ends_with(['.', ' ']) && !name.contains(['<', '>', ':', '"', '|', '?', '*']),
                "This name can’t be used on Windows."
            );
        }
        let target = paths::absolute(folder, name);
        let (url, body) = match self {
            Self::File(_) => (paths::fs("document", &target), json!({"content":""})),
            Self::Folder(_) => ("/v1/fs/mkdir".into(), json!({"path":target})),
            Self::Rename(path) => ("/v1/fs/move".into(), json!({"from":path,"to":target})),
        };
        Ok((url, body, target))
    }
}

fn rename_selection(name: &str, directory: bool) -> std::ops::Range<usize> {
    let end = name
        .rfind('.')
        .filter(|&i| !directory && i > 0)
        .unwrap_or(name.len());
    0..end
}

impl Tree {
    pub(super) fn begin(&mut self, edit: Edit, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy || self.wait_for_transfers(cx) {
            return;
        }
        let (initial, selection) = match &edit {
            Edit::Rename(path) => {
                let Some(index) = self.model.index(path) else {
                    return;
                };
                self.model.select(index, false, false);
                self.scroll.scroll_to_item(index, ScrollStrategy::Nearest);
                let entry = &self.model.rows[index].entry;
                (
                    entry.name.clone(),
                    rename_selection(&entry.name, entry.is_directory),
                )
            }
            _ => (String::new(), 0..0),
        };
        self.field.update(cx, |input, cx| {
            input.set_value(initial, window, cx);
            input.focus(window, cx);
            input.set_selected_range(selection, cx);
        });
        self.form = Some(edit);
        self.message = None;
        cx.notify();
    }

    pub(super) fn commit(&mut self, refocus: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        self.discard_stale_form();
        let Some(edit) = self.form.clone() else {
            return;
        };
        let name = self.field.read(cx).value();
        if let Edit::Rename(path) = &edit {
            self.form = None;
            if refocus {
                self.focus.focus(window, cx);
            }
            cx.notify();
            if name.trim() == paths::name(path) {
                return;
            }
        }
        let (url, body, target) = match edit.request(&name) {
            Ok(request) => request,
            Err(err) => {
                self.message = Some(err.to_string());
                cx.notify();
                return;
            }
        };
        if !matches!(edit, Edit::Rename(_)) {
            self.focus.focus(window, cx);
        }
        self.busy = true;
        self.message = None;
        let client = self.client.clone();
        let directory = self.model.directory();
        let original = directory.clone();
        let folder = paths::parent(&target).to_owned();
        run(
            cx,
            async move {
                verify_write(&client).await?;
                directory.check(&client, &folder).await?;
                client.post::<Value>(&url, &body).await
            },
            move |this, result, cx| {
                this.busy = false;
                match result {
                    Ok(response) => {
                        this.form = None;
                        let target = response["path"]
                            .as_str()
                            .map(str::to_owned)
                            .unwrap_or(target);
                        if let Edit::Rename(old) = &edit {
                            this.changed(
                                Change::Renamed {
                                    from: old.clone(),
                                    to: target.clone(),
                                },
                                cx,
                            );
                            this.model.select_path(&target);
                            cx.emit(FileRoute::Renamed {
                                from: old.clone(),
                                to: target.clone(),
                            });
                        }
                        this.model.expand_folder(paths::parent(&target));
                        this.refresh(cx);
                        if matches!(edit, Edit::File(_)) {
                            cx.emit(InspectorEvent::OpenFile(target));
                        }
                    }
                    Err(err) => this.operation_failed(&original, err),
                }
            },
        )
        .detach();
        cx.notify();
    }

    pub(super) fn upload(&mut self, folder: String, files: Vec<PathBuf>, cx: &mut Context<Self>) {
        let Some(first) = files.first() else {
            return;
        };
        if folder.is_empty() || !self.model.available(&folder, true) {
            self.missing_folder(cx);
            return;
        }
        let name = first.file_name().unwrap_or_default().to_string_lossy();
        let Some((id, permits)) = self.start_transfer("Uploading", &name, files.len(), cx) else {
            return;
        };
        let client = self.client.clone();
        let destination = folder.clone();
        let directory = self.model.directory();
        let original = directory.clone();
        run(
            cx,
            async move {
                let _permit = permits.acquire().await?;
                let upload = transfer::Upload::prepare(files, &destination).await?;
                verify_write(&client).await?;
                directory.check(&client, &destination).await?;
                upload.send(client).await
            },
            move |this, result, cx| {
                this.transfers
                    .finish(id, result.as_ref().err().map(ToString::to_string));
                match result {
                    Ok(n) => {
                        this.model.expand_folder(&folder);
                        this.refresh_after_upload(cx);
                        let text = if n == 0 {
                            "Uploaded folders".to_owned()
                        } else {
                            format!("Uploaded {n} file{}", if n == 1 { "" } else { "s" })
                        };
                        this.show_saved(text, cx);
                    }
                    Err(err) if err.is::<directory::Changed>() => {
                        this.operation_failed(&original, err);
                    }
                    Err(_) => this.refresh_after_upload(cx),
                }
            },
        )
        .detach();
    }

    pub(super) fn missing_folder(&mut self, cx: &mut Context<Self>) {
        self.transfer_failed("The upload folder changed. Choose a folder again.", cx);
    }

    pub(super) fn pick(&mut self, folder: String, cx: &mut Context<Self>) {
        let directory = self.model.directory();
        let selected = desktop_ui::prompt_for_paths(
            cx,
            PathPromptOptions {
                files: true,
                directories: true,
                multiple: true,
                prompt: Some("Upload".into()),
            },
        );
        cx.spawn(async move |weak, cx| {
            let result = selected.await;
            let _ = weak.update(cx, |this, cx| match result {
                _ if this.hidden => {}
                Ok(Ok(Some(files)))
                    if directory == this.model.directory()
                        && this.model.search_root().is_some() =>
                {
                    this.upload(folder, files, cx)
                }
                Ok(Ok(Some(_))) => this.missing_folder(cx),
                Ok(Err(err)) => this.transfer_failed(err.to_string(), cx),
                _ => {}
            });
        })
        .detach();
    }

    pub(super) fn copy_selection(&mut self, cx: &mut Context<Self>) {
        let entries = self.model.selected_roots();
        let Some(first) = entries.first() else {
            return;
        };
        if entries
            .iter()
            .any(|entry| self.workspace_file(entry).is_none())
        {
            self.transfer_failed("Choose files or folders in this workspace to copy.", cx);
            return;
        }
        let Some((id, permits)) = self.start_transfer("Copying", &first.name, entries.len(), cx)
        else {
            return;
        };
        let items = entries
            .into_iter()
            .map(|entry| clipboard::Item::entry(&entry.path, &entry.name, entry.is_directory))
            .collect();
        clipboard::copy_queued(
            self.client.clone(),
            items,
            Some(permits),
            cx,
            move |tree, error| {
                tree.transfers.finish(id, error);
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::{Edit, rename_selection};
    #[test]
    fn rename_preserves_the_last_extension_and_selects_whole_folders_and_dotfiles() {
        for (name, directory, selected) in [
            ("日本語.tar.gz", false, "日本語.tar"),
            (".env", false, ".env"),
            ("notes.md", true, "notes.md"),
            ("README", false, "README"),
        ] {
            assert_eq!(&name[rename_selection(name, directory)], selected);
        }
    }
    #[test]
    fn machine_specific_names_cannot_turn_a_windows_rename_into_an_alternate_stream() {
        let edit = Edit::Rename(r"C:\src\old".into());
        for invalid in ["new:stream", "name.", "a*b", "a?b", "a|b"] {
            assert!(edit.request(invalid).is_err(), "{invalid}");
        }
        assert_eq!(edit.request("readme.md").unwrap().2, r"C:\src\readme.md");
        assert_eq!(
            Edit::Rename("/src/old".into()).request("a:b").unwrap().2,
            "/src/a:b"
        );
    }

    #[test]
    fn creates_exclusively_and_renames_within_same_folder() {
        let (url, body, target) = Edit::File("/repo".into()).request("a b").unwrap();
        assert_eq!(url, "/v1/fs/document?path=%2Frepo%2Fa%20b");
        assert_eq!(body["content"], "");
        let rename = Edit::Rename(target);
        assert!(rename.request("../move").is_err());
        let (_, body, _) = rename.request("  renamed  ").unwrap();
        assert_eq!(body["to"], "/repo/renamed");
        assert_eq!(body["from"], "/repo/a b");
    }
}
