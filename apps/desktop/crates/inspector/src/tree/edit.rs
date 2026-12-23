use super::*;
use crate::{clipboard, transfer};
use serde_json::{Value, json};
use std::path::PathBuf;

#[derive(Clone)]
pub(super) enum Edit {
    File(String),
    Folder(String),
    Rename(String),
}

impl Edit {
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
        if self.busy {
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
        run(
            cx,
            async move { client.post::<Value>(&url, &body).await },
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
                            let expanded = this.model.open.contains(old);
                            this.model.invalidate(old);
                            if expanded {
                                this.model.open.insert(target.clone());
                            }
                            this.model.select_path(&target);
                            cx.emit(FileRoute::Renamed {
                                from: old.clone(),
                                to: target.clone(),
                            });
                        }
                        let folder = paths::parent(&target);
                        if folder != this.model.root {
                            this.model.open.insert(folder.to_owned());
                        }
                        this.refresh(cx);
                        if matches!(edit, Edit::File(_)) {
                            cx.emit(InspectorEvent::OpenFile(target));
                        }
                    }
                    Err(err) => this.message = Some(err.to_string()),
                }
            },
        )
        .detach();
        cx.notify();
    }

    pub(super) fn delete(
        &mut self,
        items: Vec<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.busy || items.is_empty() {
            return;
        }
        let title = if items.len() == 1 {
            format!("Delete “{}”?", paths::name(&items[0]))
        } else {
            format!("Delete {} items?", items.len())
        };
        let answer = window.prompt(
            PromptLevel::Warning,
            &title,
            Some("Files and folders are deleted permanently on the machine. You can’t undo this."),
            &[
                PromptButton::Cancel("Cancel".into()),
                PromptButton::Other("Delete".into()),
            ],
            cx,
        );
        cx.spawn(async move |weak, cx| {
            if answer.await != Ok(1) {
                return;
            }
            let _ = weak.update(cx, |this, cx| {
                if this.busy {
                    return;
                }
                this.busy = true;
                let client = this.client.clone();
                let body = json!({"paths":items});
                run(
                    cx,
                    async move { client.post::<Value>("/v1/fs/delete", &body).await },
                    move |this, result, cx| {
                        this.busy = false;
                        for path in items {
                            this.model.invalidate(&path);
                        }
                        this.refresh(cx);
                        this.message = result.err().map(|err| err.to_string());
                    },
                )
                .detach();
                cx.notify();
            });
        })
        .detach();
    }

    pub(super) fn upload(&mut self, folder: String, files: Vec<PathBuf>, cx: &mut Context<Self>) {
        if self.busy || folder.is_empty() || files.is_empty() {
            return;
        }
        self.busy = true;
        self.message = None;
        run(
            cx,
            transfer::upload(self.client.clone(), folder.clone(), files),
            move |this, result, cx| {
                this.busy = false;
                if folder != this.model.root {
                    this.model.open.insert(folder);
                }
                this.refresh(cx);
                this.message = Some(match result {
                    Ok(n) => format!("Uploaded {n} file{}", if n == 1 { "" } else { "s" }),
                    Err(err) => err.to_string(),
                });
            },
        )
        .detach();
        cx.notify();
    }

    pub(super) fn pick(&mut self, folder: String, cx: &mut Context<Self>) {
        let selected = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: true,
            multiple: true,
            prompt: Some("Upload".into()),
        });
        cx.spawn(async move |weak, cx| {
            let result = selected.await;
            let _ = weak.update(cx, |this, cx| match result {
                Ok(Ok(Some(files))) => this.upload(folder, files, cx),
                Ok(Err(err)) => {
                    this.message = Some(err.to_string());
                    cx.notify();
                }
                _ => {}
            });
        })
        .detach();
    }

    pub(super) fn copy_selection(&mut self, cx: &mut Context<Self>) {
        let items = self
            .model
            .selected_roots()
            .into_iter()
            .map(|entry| clipboard::Item::entry(&entry.path, &entry.name, entry.is_directory))
            .collect::<Vec<_>>();
        if self.busy || items.is_empty() {
            return;
        }
        self.busy = true;
        self.message = None;
        clipboard::copy(self.client.clone(), items, cx, |tree, error| {
            tree.busy = false;
            tree.message = error;
        });
        cx.notify();
    }

    pub(super) fn download(&mut self, entry: &Entry, cx: &mut Context<Self>) {
        let (resource, name) = if entry.is_directory {
            ("archive", format!("{}.tar", entry.name))
        } else {
            ("file", entry.name.clone())
        };
        transfer::download(
            self.client.clone(),
            paths::fs(resource, &entry.path),
            &name,
            cx,
            |this, result, cx| {
                this.message = transfer::reveal(result, cx);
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
