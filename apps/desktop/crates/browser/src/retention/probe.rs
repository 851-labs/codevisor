use crate::{BrowserPane, Phase, platform::Query};
use futures::{
    channel::oneshot,
    future::{Either, select},
};
use gpui::{App, AsyncApp, WeakEntity};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Stamp {
    pub hidden: Instant,
    pub session: u64,
    pub activity: u64,
}

#[derive(Default)]
pub(crate) struct Tracker {
    activity: u64,
    revision: u64,
    protected: bool,
    reply: Option<oneshot::Sender<bool>>,
    pub(crate) result: Option<(String, gpui::Task<()>)>,
}

impl Tracker {
    pub(crate) fn invalidate(&mut self) {
        self.activity = self.activity.wrapping_add(1);
        self.reply = None;
    }

    pub(crate) fn protect(&mut self) {
        self.protected = true;
        self.invalidate();
    }

    pub(crate) fn reset(&mut self) {
        self.protected = false;
        self.invalidate();
    }

    fn start(&mut self) -> (u64, oneshot::Receiver<bool>) {
        self.revision = self.revision.wrapping_add(1);
        let (tx, rx) = oneshot::channel();
        self.reply = Some(tx);
        (self.revision, rx)
    }

    pub(crate) fn complete(&mut self, revision: u64, idle: bool) {
        if self.revision == revision
            && let Some(reply) = self.reply.take()
        {
            let _ = reply.send(idle);
        }
    }
}

impl BrowserPane {
    pub(super) fn discard_candidate(&self, cx: &App) -> Option<Stamp> {
        let hidden = self.visibility.hidden_since()?;
        let session = self.session.as_ref()?;
        let controls = self.controls.as_ref()?;
        let (_, profile) = session.browser.as_ref()?;
        if self.retention.protected
            || self.plugin.is_some()
            || session.opener_id.is_some()
            || !profile.is_active()
            || !matches!(self.phase, Phase::Showing)
            || !self.page.restorable()
            || controls.editing
            || controls.document.media.playing
            || controls.document.media.pip
            || controls.downloads.read(cx).in_progress()
        {
            return None;
        }
        Some(Stamp {
            hidden,
            session: self.session_revision,
            activity: self.retention.activity,
        })
    }

    fn inspect_before_discard(
        &mut self,
        stamp: Stamp,
        cx: &App,
    ) -> Option<oneshot::Receiver<bool>> {
        if self.discard_candidate(cx) != Some(stamp) {
            return None;
        }
        let view = &self.session.as_ref()?.view;
        let (revision, reply) = self.retention.start();
        view.evaluate(
            Query::Discardable,
            revision,
            concat!(include_str!("../activity.js"), "(true)"),
        );
        Some(reply)
    }
}

pub(super) async fn discard(
    page: WeakEntity<BrowserPane>,
    stamp: Stamp,
    cx: &mut AsyncApp,
) -> bool {
    let Ok(Some(reply)) = page.update(cx, |pane, cx| pane.inspect_before_discard(stamp, cx)) else {
        return false;
    };
    let timeout = cx.background_executor().timer(Duration::from_secs(1));
    if !matches!(select(reply, timeout).await, Either::Left((Ok(true), _))) {
        return false;
    }
    page.update(cx, |pane, cx| {
        if pane.discard_candidate(cx) != Some(stamp) {
            return false;
        }
        pane.detach();
        pane.phase = Phase::Dormant;
        cx.notify();
        true
    })
    .unwrap_or(false)
}

#[cfg(test)]
mod tests;
