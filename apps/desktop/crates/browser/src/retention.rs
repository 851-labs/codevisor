mod monitor;
mod probe;

use crate::BrowserPane;
use async_channel::Sender;
use gpui::{App, AsyncApp, Context, EntityId, Global, Task, WeakEntity};
use probe::Stamp;
pub(super) use probe::{DownloadGuard, Tracker};
use std::{collections::HashMap, time::Duration};

#[derive(Clone)]
enum Pressure {
    Automatic { critical: bool },
    Manual(WeakEntity<BrowserPane>),
}

struct Pages {
    pages: HashMap<EntityId, WeakEntity<BrowserPane>>,
    requests: Sender<Pressure>,
    _listener: Task<()>,
    _monitor: monitor::Monitor,
}

impl Global for Pages {}

pub(super) fn register(cx: &mut Context<BrowserPane>) {
    if !cx.has_global::<Pages>() {
        let service = Pages::new(cx);
        cx.set_global(service);
    }
    let id = cx.entity_id();
    let page = cx.weak_entity();
    cx.global_mut::<Pages>().pages.insert(id, page);
    cx.on_release(move |_, cx| {
        if cx.has_global::<Pages>() {
            let service = cx.global_mut::<Pages>();
            service.pages.remove(&id);
            if service.pages.is_empty() {
                cx.remove_global::<Pages>();
            }
        }
    })
    .detach();
}

pub(super) fn unload(cx: &Context<BrowserPane>) {
    if let Some(service) = cx.try_global::<Pages>() {
        let _ = service
            .requests
            .try_send(Pressure::Manual(cx.weak_entity()));
    }
}

fn report(page: WeakEntity<BrowserPane>, count: usize, cx: &mut AsyncApp) {
    let _ = page.update(cx, |pane, cx| {
        let message = match count {
            1 => "1 tab unloaded".to_owned(),
            n => format!("{n} tabs unloaded"),
        };
        let clear = cx.spawn(async move |page, cx| {
            cx.background_executor().timer(Duration::from_secs(4)).await;
            let _ = page.update(cx, |pane, cx| {
                pane.retention.result = None;
                cx.notify();
            });
        });
        pane.retention.result = Some((message, clear));
        cx.notify();
    });
}

impl Pages {
    fn new(cx: &mut App) -> Self {
        let (requests, rx) = async_channel::bounded(2);
        let monitor = monitor::Monitor::new(requests.clone(), cx);
        let listener = cx.spawn(async move |cx| {
            while let Ok(request) = rx.recv().await {
                let count = relieve(request.clone(), cx).await;
                if let Pressure::Manual(host) = request {
                    report(host, count, cx);
                }
            }
        });
        Self {
            pages: HashMap::new(),
            requests,
            _listener: listener,
            _monitor: monitor,
        }
    }

    fn candidates(&self, cx: &App) -> Vec<(Stamp, WeakEntity<BrowserPane>)> {
        self.pages
            .values()
            .filter_map(|page| {
                let stamp = page.upgrade()?.read(cx).discard_candidate()?;
                Some((stamp, page.clone()))
            })
            .collect()
    }
}

async fn relieve(pressure: Pressure, cx: &mut AsyncApp) -> usize {
    let pages = cx.update(|cx| cx.global::<Pages>().candidates(cx));
    reclaim(pages, pressure, async |page, stamp| {
        probe::discard(page, stamp, cx).await
    })
    .await
}

async fn reclaim<T>(
    mut pages: Vec<(Stamp, T)>,
    pressure: Pressure,
    mut discard: impl AsyncFnMut(T, Stamp) -> bool,
) -> usize {
    pages.sort_unstable_by_key(|(stamp, _)| stamp.hidden);
    let mut count = 0;
    for (stamp, page) in pages {
        if discard(page, stamp).await {
            count += 1;
            if matches!(pressure, Pressure::Automatic { critical: false }) {
                break;
            }
        }
    }
    count
}

#[cfg(test)]
mod tests;
