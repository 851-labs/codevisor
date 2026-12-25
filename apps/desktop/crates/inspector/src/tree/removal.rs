mod local;

use super::{Change, Entry, Tree};
use anyhow::{Context as _, Result, ensure};
use desktop_core::{Client, background};
use desktop_ui::run;
use gpui::{AsyncWindowContext, Context, PromptButton, PromptLevel, Window};
use serde::de::IgnoredAny;
use serde_json::json;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Removal {
    Trash,
    Server,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Operation {
    Recycle,
    DeletePermanently,
}

struct Removed {
    entries: Vec<Arc<Entry>>,
    message: Option<String>,
}

impl Removed {
    fn all(entries: Vec<Arc<Entry>>) -> Self {
        Self {
            entries,
            message: None,
        }
    }

    fn stopped(mut entries: Vec<Arc<Entry>>, index: usize, error: anyhow::Error) -> Result<Self> {
        let failure = format!("Couldn’t recycle “{}”. {error}", entries[index].name);
        if index == 0 {
            anyhow::bail!("{failure}");
        }
        let message = format!("Recycled {index} of {} items. {failure}", entries.len());
        entries.truncate(index);
        Ok(Self {
            entries,
            message: Some(message),
        })
    }
}

impl Removal {
    async fn verify(client: Client, expected: Option<Self>) -> Result<Self> {
        Self::resolve(expected, client.verify_development_server().await)
    }

    fn resolve(expected: Option<Self>, verified: Result<bool>) -> Result<Self> {
        let mode = match verified
            .context("Couldn’t verify the development server. No files were removed.")?
        {
            true => Self::Trash,
            false => Self::Server,
        };
        ensure!(
            expected.is_none_or(|previous| previous == mode),
            "The server changed. No files were removed."
        );
        Ok(mode)
    }

    fn operation(self, answer: Option<usize>) -> Option<Operation> {
        match self {
            Self::Trash => Some(Operation::Recycle),
            Self::Server if answer == Some(1) => Some(Operation::DeletePermanently),
            Self::Server => None,
        }
    }

    async fn request(
        self,
        entries: &[Arc<Entry>],
        cx: &mut AsyncWindowContext,
    ) -> Option<Operation> {
        if cx.update(|window, _| window.has_active_prompt()).ok()? {
            return None;
        }
        let answer = if self == Self::Server {
            let title = match entries {
                [entry] => format!("Delete “{}”?", entry.name),
                _ => format!("Delete {} items?", entries.len()),
            };
            cx.prompt(
                PromptLevel::Warning,
                &title,
                Some("This permanently deletes the selected items on the server. You can’t undo this."),
                &[
                    PromptButton::Cancel("Cancel".into()),
                    PromptButton::Other("Delete Permanently".into()),
                ],
            )
            .await
            .ok()
        } else {
            None
        };
        self.operation(answer)
    }
}

impl Operation {
    async fn execute(
        self,
        client: Client,
        root: String,
        entries: Vec<Arc<Entry>>,
    ) -> Result<Removed> {
        match self {
            Self::Recycle => {
                tokio::task::spawn_blocking(move || local::recycle(&root, entries)).await?
            }
            Self::DeletePermanently => {
                crate::document::verify_write(&client).await?;
                let paths: Vec<_> = entries.iter().map(|entry| &entry.path).collect();
                client
                    .post::<IgnoredAny>("/v1/fs/delete", &json!({"paths": paths}))
                    .await?;
                Ok(Removed::all(entries))
            }
        }
    }
}

impl Tree {
    pub(super) fn check_removal(&self, cx: &mut Context<Self>) {
        run(
            cx,
            Removal::verify(self.client.clone(), None),
            |tree, result, _| {
                if let Ok(mode) = result {
                    tree.removal = Some(mode);
                }
            },
        )
        .detach();
    }

    pub(super) fn delete_title(&self) -> &'static str {
        match self.removal {
            Some(Removal::Trash) if cfg!(windows) => "Move to Recycle Bin",
            Some(Removal::Trash) => "Move to Trash",
            _ => "Delete…",
        }
    }

    pub(super) fn delete(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy
            || self.form.is_some()
            || window.has_active_prompt()
            || self.wait_for_transfers(cx)
        {
            return;
        }
        let entries = self.model.selected_roots();
        if entries.is_empty() {
            return;
        }
        self.busy = true;
        self.message = None;
        cx.notify();
        let verify = Removal::verify(self.client.clone(), self.removal);
        cx.spawn_in(window, async move |weak, cx| {
            let mode = background(verify).await;
            let operation = match mode {
                Ok(mode) if weak.upgrade().is_some() => Ok(mode.request(&entries, cx).await),
                Ok(_) => return,
                Err(error) => Err(error),
            };
            let _ = weak.update(cx, |tree, cx| {
                tree.busy = false;
                match operation {
                    Ok(Some(action)) => tree.remove_entries(action, entries, cx),
                    Ok(None) => {}
                    Err(error) => tree.message = Some(error.to_string()),
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn remove_entries(
        &mut self,
        action: Operation,
        entries: Vec<Arc<Entry>>,
        cx: &mut Context<Self>,
    ) {
        if !self.check_selection(&entries) {
            return;
        }
        self.busy = true;
        let client = self.client.clone();
        let root = self.model.root.clone();
        let directory = self.model.directory();
        let original = directory.clone();
        let work = async move {
            directory.recheck(&client).await?;
            action.execute(client, root, entries).await
        };
        run(cx, work, move |tree, result, cx| {
            tree.busy = false;
            match result {
                Ok(removed) => {
                    tree.changed(Change::Removed(removed.entries), cx);
                    tree.refresh(cx);
                    tree.message = removed.message;
                }
                Err(error) => {
                    if action == Operation::DeletePermanently
                        && !error.is::<super::directory::Changed>()
                    {
                        tree.refresh(cx);
                    }
                    tree.operation_failed(&original, error);
                }
            }
        })
        .detach();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_verified_development_server_skips_permanent_confirmation() {
        let local = Removal::resolve(None, Ok(true)).unwrap();
        assert_eq!(local.operation(None), Some(Operation::Recycle));
        let server = Removal::resolve(None, Ok(false)).unwrap();
        for answer in [None, Some(0), Some(2)] {
            assert_eq!(server.operation(answer), None);
        }
        assert_eq!(
            server.operation(Some(1)),
            Some(Operation::DeletePermanently)
        );
    }

    #[test]
    fn a_lost_or_changed_identity_never_switches_the_requested_operation() {
        for previous in [None, Some(Removal::Trash), Some(Removal::Server)] {
            assert!(Removal::resolve(previous, Err(anyhow::anyhow!("identity mismatch"))).is_err());
        }
        assert!(Removal::resolve(Some(Removal::Trash), Ok(false)).is_err());
        assert!(Removal::resolve(Some(Removal::Server), Ok(true)).is_err());
    }

    #[test]
    fn a_failed_recycle_retires_only_the_confirmed_prefix() {
        let items = ["a", "b", "c"].map(|name| {
            Arc::new(Entry {
                name: name.into(),
                path: format!("/repo/{name}"),
                is_directory: false,
                is_symbolic_link: false,
            })
        });
        let failure = || anyhow::anyhow!("Trash is unavailable.");
        assert!(Removed::stopped(items.to_vec(), 0, failure()).is_err());
        let partial = Removed::stopped(items.to_vec(), 1, failure()).unwrap();
        assert_eq!(partial.entries.len(), 1);
        assert_eq!(partial.entries[0].path, "/repo/a");
        let message = partial.message.unwrap();
        assert!(message.contains("1 of 3") && message.contains("“b”"));
    }
}
