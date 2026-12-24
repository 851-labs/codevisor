mod activity;
mod layout;
mod menu;
mod view;

use crate::{
    api::{Host, Identity, Target},
    link::Link,
    session::{Picture, Snapshot},
};
use activity::Watch;
pub(crate) use activity::{CaptureWait, HEARTBEAT, next_poll};
use desktop_core::{Client, navigation::Machine};
use gpui::{App, AppContext, Context, Entity, EventEmitter, Global};
use layout::{Placement, Position};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ComputerPreviewEvent {
    Ready(bool),
    OpenDesktop,
}

pub struct ComputerPreview {
    source: Source,
    state: State,
    running: bool,
    can_open_desktop: bool,
    frame: Option<Frame>,
    placement: Placement,
    hovering: bool,
}

impl EventEmitter<ComputerPreviewEvent> for ComputerPreview {}

enum State {
    Hidden,
    Watching(Link),
    Dismissed(Watch),
}

struct Source {
    key: Key,
    host: Host,
    display: String,
    supports_desktop: bool,
}

struct Frame {
    title: String,
    picture: Arc<Picture>,
}

type Key = (String, Uuid);

#[derive(Default)]
struct History {
    dismissed: HashSet<Key>,
    positions: HashMap<Key, Position>,
    last_area: Option<f32>,
}

impl Global for History {}

impl History {
    fn position(&self, key: &Key) -> Position {
        let mut position = self.positions.get(key).copied().unwrap_or_default();
        position.area = position.area.or(self.last_area);
        position
    }

    fn remember(&mut self, key: &Key, previous: Position, next: Position) {
        let saved = self.positions.entry(key.clone()).or_default();
        if previous.corner != next.corner {
            saved.corner = next.corner;
        }
        if previous.area != next.area {
            saved.area = next.area;
            self.last_area = next.area;
        }
    }
}

impl ComputerPreview {
    pub fn for_chat(
        client: &Client,
        machine: &Machine,
        local_machine_id: Option<&str>,
        session_id: &str,
        cx: &mut App,
    ) -> Option<Entity<Self>> {
        let source = Source::for_chat(client, machine, local_machine_id, session_id)?;
        let position = cx.default_global::<History>().position(&source.key);
        Some(cx.new(|cx| {
            cx.on_release(|preview: &mut Self, cx| preview.release_frame(None, cx))
                .detach();
            Self {
                source,
                state: State::Hidden,
                running: false,
                can_open_desktop: false,
                frame: None,
                placement: Placement::new(position),
                hovering: false,
            }
        }))
    }

    pub fn matches_machine(&self, machine: &Machine, local_machine_id: Option<&str>) -> bool {
        self.source.key.0 == machine.id
            && local_machine_id != Some(machine.id.as_str())
            && machine.supports("computer-use-stream-v1")
            && self.source.supports_desktop == machine.supports("screen-sharing-v1")
    }

    pub fn ready(&self) -> bool {
        self.frame.is_some()
    }

    pub fn set_desktop_available(&mut self, available: bool, cx: &mut Context<Self>) {
        let enabled = available && self.source.supports_desktop;
        if self.can_open_desktop != enabled {
            self.can_open_desktop = enabled;
            cx.notify();
        }
    }

    pub fn set_visible(&mut self, visible: bool, cx: &mut Context<Self>) {
        let attached = !matches!(self.state, State::Hidden);
        if visible == attached {
            return;
        }
        if !visible {
            self.detach(cx);
        } else if cx
            .default_global::<History>()
            .dismissed
            .contains(&self.source.key)
        {
            self.watch_for_return(cx);
        } else {
            self.attach(cx);
        }
    }

    pub fn set_turn_running(&mut self, running: bool, _cx: &mut Context<Self>) {
        if self.running == running {
            return;
        }
        self.running = running;
        match &mut self.state {
            State::Hidden => {}
            State::Watching(link) => link.set_turn_running(running),
            State::Dismissed(watch) => watch.set_turn_running(running),
        }
    }

    pub fn dismiss(&mut self, cx: &mut Context<Self>) {
        if !matches!(self.state, State::Watching(_)) {
            return;
        }
        cx.default_global::<History>()
            .dismissed
            .insert(self.source.key.clone());
        self.detach(cx);
        self.watch_for_return(cx);
    }

    pub fn reload(&mut self, cx: &mut Context<Self>) {
        if !matches!(self.state, State::Watching(_)) {
            return;
        }
        self.detach(cx);
        self.attach(cx);
    }

    fn attach(&mut self, cx: &mut Context<Self>) {
        cx.default_global::<History>()
            .dismissed
            .remove(&self.source.key);
        let mut link = Link::attach(self.source.host.clone(), None, false, Self::receive, cx);
        link.set_turn_running(self.running);
        self.state = State::Watching(link);
    }

    fn detach(&mut self, cx: &mut Context<Self>) {
        self.state = State::Hidden;
        self.replace(None, cx);
    }

    fn watch_for_return(&mut self, cx: &mut Context<Self>) {
        self.state = State::Dismissed(Watch::new(self.source.host.clone(), self.running, cx));
    }

    fn receive(&mut self, snapshot: Snapshot, cx: &mut Context<Self>) {
        if matches!(self.state, State::Watching(_)) {
            self.replace(Frame::from_snapshot(snapshot, &self.source.display), cx);
        }
    }

    fn replace(&mut self, next: Option<Frame>, cx: &mut Context<Self>) {
        let was_ready = self.ready();
        match (&self.frame, &next) {
            (None, None) => return,
            (Some(a), Some(b)) if Arc::ptr_eq(&a.picture, &b.picture) && a.title == b.title => {
                return;
            }
            _ => {}
        }
        self.release_frame(next.as_ref(), cx);
        self.frame = next;
        if !self.ready() {
            self.hovering = false;
            self.placement.cancel_drag();
        }
        if self.ready() != was_ready {
            cx.emit(ComputerPreviewEvent::Ready(self.ready()));
        }
        cx.notify();
    }

    fn release_frame(&mut self, next: Option<&Frame>, cx: &mut App) {
        if let Some(old) = self.frame.take() {
            old.picture
                .release_replaced(next.map(|frame| frame.picture.as_ref()), cx);
        }
    }

    fn position_changed(&self, previous: Position, cx: &mut Context<Self>) {
        cx.default_global::<History>().remember(
            &self.source.key,
            previous,
            self.placement.position,
        );
        cx.notify();
    }
}

impl Source {
    fn for_chat(
        client: &Client,
        machine: &Machine,
        local_machine_id: Option<&str>,
        session_id: &str,
    ) -> Option<Self> {
        if !client.is_remote()
            || local_machine_id == Some(machine.id.as_str())
            || !machine.supports("computer-use-stream-v1")
        {
            return None;
        }
        let chat = Uuid::parse_str(session_id).ok()?;
        let target = Target::ComputerUse(chat);
        Some(Self {
            key: (machine.id.clone(), chat),
            display: target.display_id()?,
            host: Host {
                preferences: None,
                client: client.clone(),
                identity: Identity::new(session_id),
                target,
            },
            supports_desktop: machine.supports("screen-sharing-v1"),
        })
    }
}

impl Frame {
    fn from_snapshot(snapshot: Snapshot, target: &str) -> Option<Self> {
        if !snapshot.live()
            || snapshot.notice.is_some()
            || snapshot.selected.as_deref() != Some(target)
        {
            return None;
        }
        let title = snapshot.display()?.name.clone();
        let picture = snapshot.picture?;
        if picture.width == 0 || picture.height == 0 || picture.stripes.is_empty() {
            return None;
        }
        Some(Self { title, picture })
    }
}

#[cfg(test)]
mod tests;
