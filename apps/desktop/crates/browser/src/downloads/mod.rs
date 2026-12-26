mod destination;
mod view;

use crate::{BrowserProfile, retention::DownloadGuard};
use destination::{Destination, suggested_name};
use futures::{
    channel::oneshot,
    future::{Either, select},
};
use gpui::{App, AppContext, AsyncApp, Context, Entity, Global, Task, WeakEntity};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    time::Duration,
};

pub trait Transfer {
    fn start(&mut self, path: &Path) -> bool;
    fn progress(&self) -> Progress;
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Progress {
    Receiving { received: u64, total: u64 },
    Complete,
    Canceled,
    Failed,
}

#[derive(Default)]
struct Profiles(HashMap<String, Entity<Downloads>>);
impl Global for Profiles {}

#[derive(Default)]
pub struct Downloads {
    items: Vec<Item>,
    next_id: usize,
    wants_presentation: std::cell::Cell<bool>,
    prompts: Option<Prompts>,
}

struct Prompts {
    queue: async_channel::Sender<Request>,
    _task: Task<()>,
}

struct Request {
    name: String,
    transfer: Box<dyn Transfer>,
    _guard: DownloadGuard,
}

struct Item {
    id: usize,
    name: String,
    state: State,
}

enum State {
    Receiving {
        received: u64,
        total: u64,
        _cancel: oneshot::Sender<()>,
    },
    Publishing,
    Complete {
        path: PathBuf,
        size: u64,
    },
    Failed,
    Canceled,
}

impl Downloads {
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }
    pub fn take_presentation(&self) -> bool {
        self.wants_presentation.take()
    }

    pub fn shared(profile: &BrowserProfile, cx: &mut App) -> Entity<Self> {
        if let Some(existing) = cx.default_global::<Profiles>().0.get(&profile.key) {
            return existing.clone();
        }
        let downloads = cx.new(|_| Self::default());
        cx.default_global::<Profiles>()
            .0
            .insert(profile.key.clone(), downloads.clone());
        downloads
    }

    pub fn reset(key: &str, cx: &mut App) {
        if let Some(downloads) = cx.default_global::<Profiles>().0.get(key).cloned() {
            downloads.update(cx, |list, cx| {
                list.prompts = None;
                list.items.clear();
                list.wants_presentation.set(false);
                cx.notify();
            });
        }
    }

    pub fn request(
        &mut self,
        name: String,
        transfer: Box<dyn Transfer>,
        guard: DownloadGuard,
        cx: &mut Context<Self>,
    ) {
        let prompts = self.prompts.get_or_insert_with(|| Prompts::new(cx));
        let request = Request {
            name: suggested_name(&name),
            transfer,
            _guard: guard,
        };
        if prompts.queue.try_send(request).is_err() {
            self.failed(name, cx);
        }
    }

    pub fn failed(&mut self, name: String, cx: &mut Context<Self>) {
        self.insert(suggested_name(&name), State::Failed, cx);
    }

    fn begin(&mut self, destination: Destination, mut request: Request, cx: &mut Context<Self>) {
        let name = display_name(&destination.chosen);
        if !request.transfer.start(&destination.staged) {
            self.failed(name, cx);
            return;
        }
        let id = self.next_id;
        let (cancel, canceled) = oneshot::channel();
        cx.spawn(async move |weak, cx| {
            follow(id, request, destination, weak, canceled, cx).await;
        })
        .detach();
        self.insert(
            name,
            State::Receiving {
                received: 0,
                total: 0,
                _cancel: cancel,
            },
            cx,
        );
    }

    fn insert(&mut self, name: String, state: State, cx: &mut Context<Self>) {
        self.items.insert(
            0,
            Item {
                id: self.next_id,
                name,
                state,
            },
        );
        self.next_id += 1;
        self.wants_presentation.set(true);
        cx.notify();
    }

    fn update(&mut self, id: usize, progress: Progress, cx: &mut Context<Self>) -> bool {
        let Some(item) = self.items.iter_mut().find(|item| item.id == id) else {
            return false;
        };
        if !item.advance(progress) {
            return false;
        }
        cx.notify();
        true
    }

    fn active_progress(&self) -> Option<f32> {
        let mut active = self.items.iter().filter_map(|item| match item.state {
            State::Receiving {
                received, total, ..
            } => Some((received as f64, total as f64)),
            _ => None,
        });
        let first = active.next()?;
        let (received, total) = active.fold(first, |(r, t), (dr, dt)| (r + dr, t + dt));
        Some(percentage(received, total))
    }

    fn clear_finished(&mut self) {
        self.items.retain(|item| !item.finished());
    }
}

impl Prompts {
    fn new(cx: &mut Context<Downloads>) -> Self {
        const MAX_QUEUED: usize = 8;
        let (queue, requests) = async_channel::bounded::<Request>(MAX_QUEUED);
        let task = cx.spawn(async move |weak, cx| {
            let directory = cx
                .background_spawn(async {
                    dirs::download_dir()
                        .or_else(dirs::home_dir)
                        .unwrap_or_default()
                })
                .await;
            while let Ok(request) = requests.recv().await {
                let selected = cx
                    .update(|app| desktop_ui::prompt_for_new_path(app, &directory, &request.name))
                    .await;
                let destination = match selected {
                    Ok(Ok(Some(path))) => {
                        cx.background_spawn(async move { Destination::prepare(path).ok() })
                            .await
                    }
                    Ok(Ok(None)) => continue,
                    _ => None,
                };
                let _ = weak.update(cx, |downloads, cx| match destination {
                    Some(destination) => downloads.begin(destination, request, cx),
                    None => downloads.failed(request.name, cx),
                });
            }
        });
        Self { queue, _task: task }
    }
}

async fn follow(
    id: usize,
    request: Request,
    destination: Destination,
    weak: WeakEntity<Downloads>,
    mut canceled: oneshot::Receiver<()>,
    cx: &mut AsyncApp,
) {
    let mut last = None;
    loop {
        let progress = request.transfer.progress();
        if last != Some(progress) {
            let accepted = weak.update(cx, |list, cx| list.update(id, progress, cx));
            if !matches!(accepted, Ok(true)) {
                return;
            }
            last = Some(progress);
        }
        match progress {
            Progress::Receiving { .. } => {
                let tick = cx.background_executor().timer(Duration::from_millis(125));
                if matches!(select(&mut canceled, tick).await, Either::Left(_)) {
                    return;
                }
            }
            Progress::Complete => break,
            _ => return,
        }
    }
    drop(request.transfer);
    let result = cx
        .background_spawn(async move { destination.publish() })
        .await;
    let _ = weak.update(cx, |list, cx| {
        if let Some(item) = list.items.iter_mut().find(|item| item.id == id) {
            item.state = match result {
                Ok((path, size)) => {
                    #[cfg(target_os = "macos")]
                    crate::platform::finished(&path);
                    item.name = display_name(&path);
                    State::Complete { path, size }
                }
                Err(_) => State::Failed,
            };
            cx.notify();
        }
    });
}

fn display_name(path: &Path) -> String {
    suggested_name(&path.file_name().unwrap_or_default().to_string_lossy())
}

fn percentage(received: f64, total: f64) -> f32 {
    if total <= 0.0 {
        return 0.0;
    }
    (100.0 * (received / total).clamp(0., 1.)) as f32
}

impl Item {
    fn finished(&self) -> bool {
        matches!(
            self.state,
            State::Complete { .. } | State::Failed | State::Canceled
        )
    }

    fn advance(&mut self, progress: Progress) -> bool {
        let State::Receiving {
            received, total, ..
        } = &mut self.state
        else {
            return false;
        };
        match progress {
            Progress::Receiving {
                received: r,
                total: t,
            } => {
                *received = r;
                *total = t;
            }
            Progress::Complete => self.state = State::Publishing,
            Progress::Canceled => self.state = State::Canceled,
            Progress::Failed => self.state = State::Failed,
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn receiving(id: usize, received: u64, total: u64) -> Item {
        Item {
            id,
            name: "file".into(),
            state: State::Receiving {
                received,
                total,
                _cancel: oneshot::channel().0,
            },
        }
    }

    #[test]
    fn progress_is_weighted_by_bytes_and_clear_keeps_pending_writes() {
        let mut list = Downloads::default();
        list.items.push(receiving(0, 3, 4));
        list.items.push(receiving(1, 2, 16));
        assert_eq!(list.active_progress(), Some(25.));
        assert!(list.items[1].advance(Progress::Failed));
        assert_eq!(list.active_progress(), Some(75.));
        list.items.push(receiving(2, 8, 0));
        assert!(list.items[0].advance(Progress::Complete));
        list.clear_finished();
        assert_eq!(list.items.len(), 2);
        assert_eq!(list.active_progress(), Some(0.));
        assert!(!list.items[0].advance(Progress::Canceled));
        assert!(list.items[1].advance(Progress::Receiving {
            received: 8,
            total: 7
        }));
        assert_eq!(list.active_progress(), Some(100.));
    }

    #[test]
    fn cancel_signals_the_transfer_and_late_updates_cannot_resurrect_a_row() {
        let mut item = receiving(0, 0, 0);
        let (cancel, mut canceled) = oneshot::channel();
        item.state = State::Receiving {
            received: 1,
            total: 2,
            _cancel: cancel,
        };
        assert_eq!(canceled.try_recv(), Ok(None));
        assert!(item.advance(Progress::Canceled));
        assert!(canceled.try_recv().is_err());
        assert!(!item.advance(Progress::Complete));
        assert!(!item.advance(Progress::Failed));
        assert!(matches!(item.state, State::Canceled));
    }
}
