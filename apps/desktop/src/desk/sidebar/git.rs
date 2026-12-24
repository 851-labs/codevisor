mod badge;
mod cache;
mod target;

use super::Desk;
use crate::profile::ServerState;
pub(super) use badge::badge;
use cache::{CONCURRENCY, Cached, Details, RowGit};
use desktop_core::{
    Client, background,
    navigation::{Git, Workspace},
};
use gpui::{App, Context, Task};
use std::{
    cell::RefCell,
    collections::HashMap,
    time::{Duration, Instant},
};
use target::{Source, Target};

const COALESCE: Duration = Duration::from_millis(250);
const TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Default)]
pub(in crate::desk) struct GitState {
    cache: HashMap<Target, Cached>,
    pending: RefCell<HashMap<Target, Task<()>>>,
    visible: RefCell<Vec<Target>>,
    wake: RefCell<Option<Wake>>,
}

struct Wake {
    at: Instant,
    _task: Task<()>,
}

pub(super) struct GitRows<'a> {
    state: &'a GitState,
    wanted: Details,
    enabled: bool,
    visible: Vec<Target>,
    now: Instant,
    next: Option<Instant>,
}

impl GitRows<'_> {
    pub(super) fn get<'a>(&'a mut self, owner: &'a Desk, ws: &'a Workspace) -> RowGit<'a> {
        if !self.wanted.any() {
            return RowGit::default();
        }
        let key = match Source::for_row(owner, ws) {
            Some(Source::Embedded(git)) => return self.wanted.row(git),
            Some(Source::Lookup(key)) if self.enabled => key,
            _ => return RowGit::default(),
        };
        let cached = self.state.cache.get(&key);
        if !self.state.pending.borrow().contains_key(&key) {
            let at = cached
                .and_then(|item| item.next(self.wanted, self.now))
                .unwrap_or(self.now);
            self.next = Some(self.next.map_or(at, |next| next.min(at)));
        }
        self.visible.push(key);
        cached
            .map(|item| item.row(self.wanted, self.now))
            .unwrap_or_default()
    }

    pub(super) fn finish(self, cx: &Context<Desk>) {
        self.state.show(self.visible);
        if let Some(next) = self.next {
            self.state.schedule(next, cx);
        } else {
            self.state.wake.take();
        }
    }
}

impl Desk {
    pub(in crate::desk) fn sync_sidebar_git(&mut self, cx: &mut Context<Self>) {
        if self.visible {
            self.sidebar_git.schedule(Instant::now(), cx);
        } else {
            self.sidebar_git.wake.take();
            self.sidebar_git.show(Vec::new());
        }
    }

    pub(super) fn git_rows(&self, settings: &ServerState) -> GitRows<'_> {
        let wanted = Details::requested(settings);
        GitRows {
            state: &self.sidebar_git,
            wanted,
            enabled: wanted.any() && self.git_visible(),
            now: Instant::now(),
            visible: Vec::new(),
            next: None,
        }
    }

    fn refresh_sidebar_git(&mut self, cx: &mut Context<Self>) {
        self.sidebar_git.wake.take();
        let now = Instant::now();
        self.sidebar_git.cache.retain(|_, item| item.current(now));
        let wanted = Details::requested(&self.sidebar_host(cx).state);
        if !wanted.any() || !self.git_visible() {
            return;
        }
        let plan = self.sidebar_git.plan(wanted, now);
        for (key, request) in plan {
            if let Some(client) = key.owner(self, cx).map(|owner| owner.client.clone()) {
                self.start_git_lookup(key, request, client, cx);
            }
        }
    }

    fn start_git_lookup(
        &mut self,
        key: Target,
        request: Details,
        client: Client,
        cx: &mut Context<Self>,
    ) {
        let target = key.clone();
        let task = cx.spawn(async move |weak, cx| {
            let check = client.clone();
            let verified = background(async move { verify(&check).await })
                .await
                .is_ok();
            let ready = verified
                && weak
                    .update(cx, |desk, cx| desk.wants_git(&target, request, cx))
                    .unwrap_or(false);
            let git = if ready {
                let path = target.path.clone();
                background(async move { fetch(client, &path, request).await })
                    .await
                    .ok()
            } else {
                None
            };
            let _ = weak.update(cx, |desk, cx| {
                desk.sidebar_git.pending.get_mut().remove(&target);
                if desk.wants_git(&target, request, cx) {
                    let cached = desk.sidebar_git.cache.entry(target).or_default();
                    if git.is_none() {
                        *cached = Cached::default();
                    }
                    cached.record(request, git.unwrap_or_default(), Instant::now());
                }
                cx.notify();
            });
        });
        self.sidebar_git.pending.get_mut().insert(key, task);
    }

    fn wants_git(&self, key: &Target, request: Details, cx: &App) -> bool {
        let wanted = Details::requested(&self.sidebar_host(cx).state);
        (!request.branch || wanted.branch)
            && (!request.pull_request || wanted.pull_request)
            && self.git_visible()
            && self.sidebar_git.visible.borrow().contains(key)
            && key.owner(self, cx).is_some()
    }
}

impl GitState {
    fn show(&self, visible: Vec<Target>) {
        self.pending
            .borrow_mut()
            .retain(|key, _| visible.contains(key));
        self.visible.replace(visible);
    }

    fn schedule(&self, deadline: Instant, cx: &Context<Desk>) {
        let mut wake = self.wake.borrow_mut();
        let now = Instant::now();
        if self.pending.borrow().len() >= CONCURRENCY
            || wake
                .as_ref()
                .is_some_and(|w| w.at == deadline || (w.at <= now && deadline <= now))
        {
            return;
        }
        let wait = deadline.saturating_duration_since(now).max(COALESCE);
        let task = cx.spawn(async move |weak, cx| {
            cx.background_executor().timer(wait).await;
            let _ = weak.update(cx, |desk, cx| desk.refresh_sidebar_git(cx));
        });
        *wake = Some(Wake {
            at: deadline,
            _task: task,
        });
    }
}

async fn fetch(client: Client, path: &str, request: Details) -> anyhow::Result<Git> {
    let (branch, pull_request) = tokio::join!(
        read_if(request.branch, client.git_branch(path)),
        read_if(request.pull_request, client.git_pull_request(path)),
    );
    verify(&client).await?;
    Ok(Git {
        branch,
        pull_request,
        ..Default::default()
    })
}

async fn verify(client: &Client) -> anyhow::Result<()> {
    tokio::time::timeout(TIMEOUT, client.verify_connection()).await?
}

async fn read_if<T>(
    enabled: bool,
    read: impl Future<Output = anyhow::Result<Option<T>>>,
) -> Option<T> {
    if !enabled {
        return None;
    }
    tokio::time::timeout(TIMEOUT, read).await.ok()?.ok()?
}
