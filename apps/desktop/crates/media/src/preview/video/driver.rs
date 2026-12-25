use super::{Request, Staged, Time, Viewer};
use crate::preview::platform::embedded::Child;
use gpui::{AsyncApp, Context, Task};
use std::{
    cell::Cell,
    rc::{Rc, Weak},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::sync::{mpsc, oneshot};

const SCRIPT: &str = include_str!("frame.mjs");

pub(in crate::preview::platform) struct Player {
    pub(super) source: Arc<Staged>,
    ready: Rc<Cell<bool>>,
    _driver: Task<()>,
}

impl Player {
    pub(in crate::preview::platform) fn new(child: Weak<Child>, cx: &mut Context<Viewer>) -> Self {
        let (send, mut receiver) = mpsc::channel::<Request>(1);
        let ready = Rc::new(Cell::new(false));
        let available = ready.clone();
        let sequence = Arc::new(AtomicU64::new(0));
        let source = Arc::new(Staged {
            send,
            sequence: sequence.clone(),
        });
        let driver = cx.spawn(async move |viewer, cx| {
            if !probe(&child, cx).await {
                return;
            }
            available.set(true);
            if viewer.update(cx, |_, cx| cx.notify()).is_err() {
                return;
            }
            while let Some(request) = receiver.recv().await {
                if let Some(json) = capture(&child, &sequence, &request, cx).await {
                    let _ = request.reply.send(json);
                }
            }
        });
        Self {
            source,
            ready,
            _driver: driver,
        }
    }

    pub(in crate::preview::platform) fn ready(&self) -> bool {
        self.ready.get()
    }

    pub(super) fn restore(&self, child: &Child, position: Time) {
        self.source.advance();
        let (tx, _) = oneshot::channel();
        child.evaluate(&script("restore", Some(position)), tx);
    }
}

fn script(action: &str, time: Option<Time>) -> String {
    let position = time.map_or_else(|| "null".to_owned(), |t| t.seconds().to_string());
    let query = SCRIPT.trim_start_matches("export ");
    format!(r#"({query})(document, "{action}", {position})"#)
}

async fn evaluate(child: &Weak<Child>, action: &str, time: Option<Time>) -> Option<String> {
    let (reply, receive) = oneshot::channel();
    child.upgrade()?.evaluate(&script(action, time), reply);
    receive.await.ok()
}

async fn probe(child: &Weak<Child>, cx: &AsyncApp) -> bool {
    for _ in 0..100 {
        match evaluate(child, "probe", None).await.as_deref() {
            Some(r#""ready""#) => return true,
            Some(r#""failed""#) => return false,
            _ => {
                cx.background_executor()
                    .timer(Duration::from_millis(140))
                    .await
            }
        }
    }
    false
}

async fn capture(
    child: &Weak<Child>,
    sequence: &AtomicU64,
    request: &Request,
    cx: &AsyncApp,
) -> Option<String> {
    let mut action = if request.time.is_some() {
        "seek"
    } else {
        "pause"
    };
    loop {
        if request.reply.is_closed() || request.sequence != sequence.load(Ordering::Relaxed) {
            return None;
        }
        let json = evaluate(child, action, request.time).await?;
        if json.as_str() != r#""wait""# {
            return json.starts_with('{').then_some(json);
        }
        action = "read";
        cx.background_executor()
            .timer(Duration::from_millis(32))
            .await;
    }
}
