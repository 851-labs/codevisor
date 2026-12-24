use crate::{
    ScreenPane,
    api::{Host, Target},
    session::{self, Command, Snapshot, Updates},
};
use desktop_core::ConnectionId;
use gpui::{Context, Global, Task};
use std::{
    collections::HashMap,
    rc::{Rc, Weak},
    sync::Arc,
};
use tokio::sync::{Notify, mpsc, watch};

pub(crate) struct Link {
    feed: Rc<Feed>,
    running: bool,
    _task: Task<()>,
}

struct Feed {
    snapshots: watch::Receiver<Snapshot>,
    restart: Arc<Notify>,
    turns: watch::Sender<usize>,
}

#[derive(Default)]
struct Targets(HashMap<(ConnectionId, Target), Weak<Feed>>);

impl Global for Targets {}

impl Targets {
    fn join(&mut self, key: (ConnectionId, Target), start: impl FnOnce() -> Feed) -> Rc<Feed> {
        self.0.retain(|_, feed| feed.strong_count() > 0);
        if let Some(feed) = self.0.get(&key).and_then(Weak::upgrade)
            && !feed.closed()
        {
            return feed;
        }
        let feed = Rc::new(start());
        self.0.insert(key, Rc::downgrade(&feed));
        feed
    }
}

impl Feed {
    fn channels() -> (Self, Updates) {
        let (updates, snapshots) = watch::channel(Snapshot::default());
        (
            Self {
                snapshots,
                restart: Arc::default(),
                turns: watch::channel(0).0,
            },
            updates,
        )
    }

    fn closed(&self) -> bool {
        self.snapshots.has_changed().is_err()
    }

    fn send(&self, tx: &mpsc::Sender<Command>, command: Command) -> bool {
        let transient = match &command {
            Command::Input(event) => event.transient(),
            Command::Simulator(msg) => msg["touch"]["phase"] == "moved",
            _ => false,
        };
        if transient && tx.capacity() < 64 {
            return false;
        }
        match tx.try_send(command) {
            Ok(()) => true,
            Err(mpsc::error::TrySendError::Closed(_)) => false,
            Err(mpsc::error::TrySendError::Full(_)) => {
                self.restart.notify_one();
                false
            }
        }
    }

    fn start(host: Host, display: Option<String>, open: bool) -> Self {
        let (feed, updates) = Self::channels();
        desktop_core::spawn(session::run(
            host,
            display,
            open,
            updates,
            feed.restart.clone(),
            feed.turns.subscribe(),
        ));
        feed
    }
}

impl Link {
    pub(crate) fn attach<T: 'static>(
        host: Host,
        display: Option<String>,
        open: bool,
        receive: fn(&mut T, Snapshot, &mut Context<T>),
        cx: &mut Context<T>,
    ) -> Self {
        let feed = if host.target.is_desktop() {
            Rc::new(Feed::start(host, display, open))
        } else {
            let key = (host.client.connection_id(), host.target.clone());
            cx.default_global::<Targets>()
                .join(key, || Feed::start(host, None, open))
        };
        let mut stream = feed.snapshots.clone();
        stream.mark_changed();
        let task = cx.spawn(async move |weak, cx| {
            while stream.changed().await.is_ok() {
                let next = stream.borrow_and_update().clone();
                if weak.update(cx, |pane, cx| receive(pane, next, cx)).is_err() {
                    break;
                }
            }
        });
        Self {
            feed,
            running: false,
            _task: task,
        }
    }

    pub(crate) fn set_turn_running(&mut self, running: bool) {
        if self.running != running {
            self.running = running;
            self.feed.turns.send_modify(|count| {
                if running {
                    *count += 1;
                } else {
                    *count -= 1;
                }
            });
        }
    }
}

impl Drop for Link {
    fn drop(&mut self) {
        self.set_turn_running(false);
    }
}

impl ScreenPane {
    pub(crate) fn send(&self, command: Command) {
        self.try_send(command);
    }

    pub(crate) fn try_send(&self, command: Command) -> bool {
        let (Some(link), Some(tx)) = (&self.link, &self.view.commands) else {
            return false;
        };
        link.feed.send(tx, command)
    }

    pub(crate) fn connect(&mut self, open: bool, cx: &mut Context<Self>) {
        if self.simulator
            && let Some(link) = &self.link
            && !link.feed.closed()
        {
            link.feed.restart.notify_one();
            self.release(cx);
            return;
        }
        self.disconnect(cx);
        if !self.visible {
            return;
        }
        let target = if self.simulator {
            let Some(id) = self.preferred.clone() else {
                return;
            };
            Target::Simulator(id)
        } else {
            Target::Desktop
        };
        let host = Host {
            preferences: (!self.simulator).then(|| crate::preferences::Store::shared(cx)),
            client: self.client.clone(),
            identity: self.identity.clone(),
            target,
        };
        self.link = Some(Link::attach(
            host,
            self.preferred.clone(),
            open,
            Self::receive,
            cx,
        ));
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simulator_actions_report_a_full_or_closed_command_queue() {
        let (feed, _updates) = Feed::channels();
        let (tx, mut rx) = mpsc::channel(1);
        let rotate = || Command::Simulator(serde_json::json!({"rotate":{"_0":"landscapeLeft"}}));
        assert!(feed.send(&tx, rotate()));
        assert!(!feed.send(&tx, rotate()));
        assert!(matches!(rx.try_recv(), Ok(Command::Simulator(_))));
        drop(rx);
        assert!(!feed.send(&tx, rotate()));
    }

    #[test]
    fn pointer_floods_leave_room_for_releases_and_stalled_input_resets_the_lease() {
        use crate::input::{Input, Pointer};
        use futures::FutureExt;

        let (feed, _) = Feed::channels();
        let (tx, mut commands) = mpsc::channel(256);
        let point = Pointer { x: 0.5, y: 0.5 };
        for _ in 0..500 {
            feed.send(&tx, Command::Input(Input::Move(point, 0)));
        }
        feed.send(&tx, Command::Control(None));
        assert!(tx.capacity() > 0);
        let mut last = None;
        while let Ok(command) = commands.try_recv() {
            last = Some(command);
        }
        assert!(matches!(last, Some(Command::Control(None))));
        assert!(feed.restart.notified().now_or_never().is_none());
        for _ in 0..=256 {
            feed.send(&tx, Command::Control(None));
        }
        assert!(feed.restart.notified().now_or_never().is_some());
    }

    #[test]
    fn a_chat_shares_video_and_polls_quickly_while_any_visible_turn_is_running() {
        let machine = desktop_core::Client::new("https://remote.invalid", None)
            .unwrap()
            .connection_id();
        let chat = uuid::Uuid::from_u128(12);
        let key = (machine, Target::ComputerUse(chat));
        let mut pool = Targets::default();
        let (feed, updates) = Feed::channels();
        let turns = feed.turns.subscribe();
        let link = |feed| Link {
            feed,
            running: false,
            _task: Task::ready(()),
        };
        let mut first = link(pool.join(key.clone(), || feed));
        let mut second = link(pool.join(key, || panic!("Duplicate stream")));
        let simulator = pool.join((machine, Target::Simulator(chat.to_string())), || {
            Feed::channels().0
        });
        assert!(!Rc::ptr_eq(&simulator, &first.feed));

        first.set_turn_running(true);
        first.set_turn_running(true);
        second.set_turn_running(true);
        assert_eq!(*turns.borrow(), 2);
        drop(first);
        assert_eq!(*turns.borrow(), 1);
        assert!(!updates.is_closed());
        second.set_turn_running(false);
        assert_eq!(*turns.borrow(), 0);
        drop(second);
        assert!(updates.is_closed());
    }

    #[test]
    fn joins_only_the_same_live_simulator_and_releases_when_the_last_pane_leaves() {
        let connection = || {
            desktop_core::Client::new("https://example.invalid", None)
                .unwrap()
                .connection_id()
        };
        let machine = connection();
        let key = (machine, Target::Simulator("UDID".into()));
        let mut pool = Targets::default();
        let (feed, updates) = Feed::channels();
        let a = pool.join(key.clone(), || feed);
        let b = pool.join(key.clone(), || panic!("Unexpected second connection"));
        assert!(Rc::ptr_eq(&a, &b));
        let second = (machine, Target::Simulator("other".into()));
        let other = pool.join(second.clone(), || Feed::channels().0);
        assert!(!Rc::ptr_eq(&a, &other));
        let different = pool.join((connection(), key.1), || Feed::channels().0);
        assert!(!Rc::ptr_eq(&a, &different));
        drop(a);
        assert!(!updates.is_closed());
        assert!(other.closed());
        let rejoined = pool.join(second, || Feed::channels().0);
        assert!(!Rc::ptr_eq(&other, &rejoined));
        drop(b);
        assert!(updates.is_closed());
    }
}
