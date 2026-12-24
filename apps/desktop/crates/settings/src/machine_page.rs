use super::*;
use gpui::AnyView;

pub(super) enum MachinePage<V = AnyView> {
    Inactive,
    Pending(SettingsTab),
    Mounted { view: V, busy: bool },
}

impl<V> MachinePage<V> {
    pub fn active(&self) -> bool {
        !matches!(self, Self::Inactive)
    }

    pub fn busy(&self) -> bool {
        matches!(self, Self::Mounted { busy: true, .. })
    }

    pub fn request(&mut self, tab: SettingsTab) -> Option<SettingsEvent> {
        if self.active() {
            return None;
        }
        let event = match tab {
            SettingsTab::Machines => SettingsEvent::Machines,
            SettingsTab::Sandboxes => SettingsEvent::Sandboxes,
            _ => return None,
        };
        *self = Self::Pending(tab);
        Some(event)
    }

    fn mount(&mut self, tab: SettingsTab, view: V) -> bool {
        if !matches!(self, Self::Pending(expected) if *expected == tab) {
            return false;
        }
        *self = Self::Mounted { view, busy: false };
        true
    }

    fn set_busy(&mut self, busy: bool) -> bool {
        let Self::Mounted { busy: current, .. } = self else {
            return false;
        };
        std::mem::replace(current, busy) != busy
    }
}

impl SettingsPane {
    pub fn mount_machine_page(&mut self, tab: SettingsTab, page: AnyView, cx: &mut Context<Self>) {
        if self.current_tab() == tab && self.machine_page.mount(tab, page) {
            self.focus_pending = false;
            cx.notify();
        }
    }

    pub fn set_machine_busy(&mut self, busy: bool, cx: &mut Context<Self>) {
        if self.machine_page.set_busy(busy) {
            cx.notify();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use SettingsTab::{General, Machines, Sandboxes};

    #[test]
    fn a_request_accepts_one_matching_view_and_ignores_stale_mounts() {
        let mut page = MachinePage::Inactive;
        assert_eq!(page.request(General), None);
        assert_eq!(page.request(Machines), Some(SettingsEvent::Machines));
        assert_eq!(page.request(Machines), None);
        assert!(!page.mount(Sandboxes, "stale"));
        assert!(page.mount(Machines, "current"));
        assert!(!page.mount(Machines, "duplicate"));
        assert_eq!(page.request(Machines), None);
        assert!(matches!(
            page,
            MachinePage::Mounted {
                view: "current",
                ..
            }
        ));
    }

    #[test]
    fn only_mounted_pages_can_block_navigation_and_busy_updates_are_idempotent() {
        let mut page = MachinePage::Inactive;
        assert!(!page.set_busy(true));
        assert_eq!(page.request(Sandboxes), Some(SettingsEvent::Sandboxes));
        assert!(!page.set_busy(true));
        assert!(page.mount(Sandboxes, ()));
        assert!(!page.busy());
        assert!(page.set_busy(true));
        assert!(!page.set_busy(true));
        assert!(page.busy());
        assert!(page.set_busy(false));
        assert!(!page.busy());
    }
}
