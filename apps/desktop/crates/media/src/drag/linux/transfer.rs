use super::offer::Offer;
use crate::workspace::{MAX_BYTES, Staged};
use desktop_core::WorkspaceFile;
use gpui::{AnyWindowHandle, App, Global, Task};
use gpui_component::{WindowExt, notification::Notification};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use url::Url;

const RESPONSE_WINDOW: Duration = Duration::from_secs(5);
const COPY_WINDOW: Duration = Duration::from_secs(120);
const ACCEPT_WINDOW: Duration = Duration::from_millis(180);

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Decision {
    Wait,
    Cancel,
    Copy,
}

pub(super) fn decision(
    available: bool,
    current: bool,
    accepted: bool,
    elapsed: Duration,
) -> Decision {
    if !available || !current {
        Decision::Cancel
    } else if accepted {
        Decision::Copy
    } else if elapsed < ACCEPT_WINDOW {
        Decision::Wait
    } else {
        Decision::Cancel
    }
}

#[derive(Default)]
struct Transfers {
    pending: Option<Task<()>>,
    files: BTreeMap<PathBuf, (Staged, u64)>,
}

impl Global for Transfers {}

impl Transfers {
    fn available_bytes(&self) -> u64 {
        let stored = self.files.values().map(|(_, size)| size).sum::<u64>();
        (2 * MAX_BYTES).saturating_sub(stored).min(MAX_BYTES)
    }

    fn keep(&mut self, item: Staged, bytes: u64) -> PathBuf {
        let path = item.path().to_owned();
        self.files.insert(path.clone(), (item, bytes));
        path
    }

    fn remove(&mut self, path: &Path) -> Option<Staged> {
        self.files.remove(path).map(|(item, _)| item)
    }
}

pub(super) fn send(file: WorkspaceFile, mut offer: Offer, window: AnyWindowHandle, cx: &mut App) {
    if !cx.has_global::<Transfers>() {
        cx.on_app_quit(|cx| {
            let state = cx.global_mut::<Transfers>();
            state.pending = None;
            state.files.clear();
            async {}
        })
        .detach();
    }
    let task = cx.spawn(async move |cx| {
        let start = Instant::now();
        loop {
            match decision(
                file.available(),
                offer.current(),
                offer.accepted(),
                start.elapsed(),
            ) {
                Decision::Cancel => return,
                Decision::Copy => break,
                Decision::Wait => {
                    cx.background_executor()
                        .timer(Duration::from_millis(10))
                        .await
                }
            }
        }
        let limit = cx.update(|cx| cx.global::<Transfers>().available_bytes());
        let source = file.clone();
        let result = desktop_core::background(async move {
            Staged::fetch_bounded(&source, &std::env::temp_dir(), limit).await
        })
        .await;
        if !file.available() || !offer.accepted() {
            return;
        }
        let Some((item, size, uri)) = result
            .ok()
            .and_then(|(item, size)| uri_list(item.path()).map(|uri| (item, size, uri)))
        else {
            let _ = window.update(cx, |_, window, cx| {
                window.push_notification(
                    Notification::error("Try again in two minutes or use Save As.")
                        .title("Couldn't copy the dragged item"),
                    cx,
                );
            });
            return;
        };
        let path = cx.update(|cx| retain(item, size, cx));
        offer.release(uri, file);
        cx.background_executor().timer(RESPONSE_WINDOW).await;
        if !offer.delivered() {
            cx.update(|cx| discard(&path, cx));
        }
    });
    cx.default_global::<Transfers>().pending = Some(task);
}

fn retain(item: Staged, size: u64, cx: &mut App) -> PathBuf {
    let path = cx.global_mut::<Transfers>().keep(item, size);
    let expiry = path.clone();
    cx.spawn(async move |cx| {
        cx.background_executor().timer(COPY_WINDOW).await;
        cx.update(|cx| discard(&expiry, cx));
    })
    .detach();
    path
}

fn discard(path: &Path, cx: &mut App) {
    if let Some(item) = cx.global_mut::<Transfers>().remove(path) {
        cx.background_executor()
            .spawn(async move { drop(item) })
            .detach();
    }
}

pub(super) fn uri_list(path: &Path) -> Option<String> {
    let uri = Url::from_file_path(path).ok()?;
    Some(format!("{uri}\r\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_have_a_shared_budget_and_expire_independently_even_for_identical_names() {
        let root = tempfile::tempdir().unwrap();
        let stage = || Staged::create(root.path(), "notes.txt", false).unwrap().0;
        let mut state = Transfers::default();
        let first = state.keep(stage(), MAX_BYTES);
        let second = state.keep(stage(), MAX_BYTES - 17);
        assert_ne!(first, second);
        assert!(first.is_file() && second.is_file());
        assert_eq!(state.available_bytes(), 17);
        drop(state.remove(&first));
        assert!(!first.exists());
        assert_eq!(state.available_bytes(), MAX_BYTES);
        assert!(state.remove(&first).is_none());
        assert!(second.exists());
        drop(state);
        assert!(!second.exists());
        assert_eq!(root.path().read_dir().unwrap().count(), 0);
    }
}
