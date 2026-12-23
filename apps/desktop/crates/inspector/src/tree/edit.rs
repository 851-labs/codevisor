use super::*;
use crate::transfer;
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
        anyhow::ensure!(
            paths::valid_leaf(name),
            "Enter a single file or folder name."
        );
        let folder = match self {
            Self::File(folder) | Self::Folder(folder) => folder,
            Self::Rename(path) => paths::parent(path),
        };
        let target = paths::absolute(folder, name);
        let (url, body) = match self {
            Self::File(_) => (paths::fs("document", &target), json!({"content":""})),
            Self::Folder(_) => ("/v1/fs/mkdir".into(), json!({"path":target})),
            Self::Rename(path) => ("/v1/fs/move".into(), json!({"from":path,"to":target})),
        };
        Ok((url, body, target))
    }
}

impl Tree {
    pub(super) fn begin(&mut self, edit: Edit, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        let initial = match &edit {
            Edit::Rename(path) => paths::name(path).to_owned(),
            _ => String::new(),
        };
        self.field.update(cx, |input, cx| {
            input.set_value(initial, window, cx);
            input.focus(window, cx);
            input.select_all(window, cx);
        });
        self.form = Some(edit);
        self.message = None;
        cx.notify();
    }

    pub(super) fn commit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        let Some(edit) = self.form.clone() else {
            return;
        };
        let name = self.field.read(cx).value();
        let (url, body, target) = match edit.request(&name) {
            Ok(request) => request,
            Err(err) => {
                self.message = Some(err.to_string());
                cx.notify();
                return;
            }
        };
        self.focus.focus(window, cx);
        if matches!(&edit,Edit::Rename(path) if path==&target) {
            self.form = None;
            cx.notify();
            return;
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
                    Ok(_) => {
                        this.form = None;
                        if let Edit::Rename(old) = &edit {
                            let expanded = this.model.open.contains(old);
                            this.model.invalidate(old);
                            if expanded {
                                this.model.open.insert(target.clone());
                            }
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
    use super::Edit;
    #[test]
    fn creates_exclusively_and_renames_within_same_folder() {
        let (url, body, target) = Edit::File("/repo".into()).request("a b").unwrap();
        assert_eq!(url, "/v1/fs/document?path=%2Frepo%2Fa%20b");
        assert_eq!(body["content"], "");
        let rename = Edit::Rename(target);
        assert!(rename.request("../move").is_err());
        let (_, body, _) = rename.request("renamed").unwrap();
        assert_eq!(body["to"], "/repo/renamed");
        assert_eq!(body["from"], "/repo/a b");
    }
}
