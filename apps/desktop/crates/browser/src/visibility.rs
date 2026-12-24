use std::{cell::Cell, rc::Rc, time::Instant};

#[derive(Default)]
pub(super) struct Visibility {
    mounts: Cell<usize>,
    hidden: Cell<Option<Instant>>,
}

pub(super) struct Presence(Rc<Visibility>);

impl Visibility {
    pub fn mount(self: &Rc<Self>) -> Presence {
        self.mounts.set(self.mounts.get() + 1);
        Presence(self.clone())
    }

    pub fn reveal(&self) -> Option<Instant> {
        self.hidden.take()
    }

    pub fn hidden_since(&self) -> Option<Instant> {
        self.hidden.get()
    }

    pub fn visible(&self) -> bool {
        self.hidden_since().is_none()
    }
}

impl Drop for Presence {
    fn drop(&mut self) {
        let remaining = self.0.mounts.get() - 1;
        self.0.mounts.set(remaining);
        if remaining == 0 {
            self.0.hidden.set(Some(Instant::now()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Rc, Visibility};

    #[test]
    fn late_release_from_previous_window_does_not_hide_a_moved_tab() {
        let visibility = Rc::new(Visibility::default());
        let before = visibility.mount();
        let after = visibility.mount();
        drop(before);
        assert!(visibility.visible());
        drop(after);
        assert!(visibility.hidden_since().is_some());
    }

    #[test]
    fn a_remounted_tab_consumes_the_last_hidden_time_only_once() {
        let visibility = Rc::new(Visibility::default());
        assert!(visibility.visible());
        drop(visibility.mount());
        let hidden = visibility.hidden_since().unwrap();
        let _mount = visibility.mount();
        assert_eq!(visibility.reveal(), Some(hidden));
        assert!(visibility.visible());
        assert_eq!(visibility.reveal(), None);
    }
}
