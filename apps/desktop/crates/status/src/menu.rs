use async_channel::{Receiver, Sender, bounded};

const ACTION_CAPACITY: usize = 16;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MenuBarAction {
    Open,
    Settings,
    Quit,
}

impl MenuBarAction {
    pub(crate) fn title(self) -> &'static str {
        match self {
            Self::Open => "Open Codevisor",
            Self::Settings => "Settings…",
            Self::Quit => "Quit Codevisor",
        }
    }
}

pub(crate) const MENU: [(i32, Option<MenuBarAction>); 4] = [
    (1, Some(MenuBarAction::Open)),
    (2, Some(MenuBarAction::Settings)),
    (3, None),
    (4, Some(MenuBarAction::Quit)),
];

#[derive(Clone)]
pub(crate) struct Actions(Sender<MenuBarAction>);

impl Actions {
    pub(crate) fn channel() -> (Self, Receiver<MenuBarAction>) {
        let (sender, receiver) = bounded(ACTION_CAPACITY);
        (Self(sender), receiver)
    }

    pub(crate) fn select(&self, id: i32) {
        if let Some((_, Some(action))) = MENU.into_iter().find(|(key, _)| *key == id) {
            self.send(action);
        }
    }

    pub(crate) fn send(&self, action: MenuBarAction) {
        if action == MenuBarAction::Quit {
            let _ = self.0.force_send(action);
        } else {
            let _ = self.0.try_send(action);
        }
    }

    pub(crate) fn close(&self) {
        self.0.close();
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.0.is_closed()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_busy_host_still_receives_quit_when_open_requests_fill_the_queue() {
        let (actions, receiver) = Actions::channel();
        for _ in 0..128 {
            actions.send(MenuBarAction::Open);
        }
        assert!(receiver.is_full());
        actions.send(MenuBarAction::Quit);
        actions.send(MenuBarAction::Settings);
        let queued = std::iter::from_fn(|| receiver.try_recv().ok());
        assert_eq!(queued.last(), Some(MenuBarAction::Quit));
        drop(receiver);
        assert!(actions.is_closed());
    }
}
