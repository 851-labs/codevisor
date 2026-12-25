use super::{Desk, Request, Scene, SettingsTab};
use gpui::{Context, WeakEntity};

impl Request {
    pub(super) fn disconnected(&self) -> Self {
        let tab = match self {
            Self::Open => return Self::Open,
            Self::Tab(SettingsTab::Voice) => SettingsTab::General,
            Self::Tab(tab) => *tab,
            Self::Project(_) => SettingsTab::Projects,
            Self::Plugin { .. } => SettingsTab::Plugins,
            Self::Accounts { .. } | Self::Claude => SettingsTab::Harnesses,
            Self::DesktopSetup => SettingsTab::Machines,
            Self::Archive(_) => SettingsTab::Sandboxes,
        };
        Self::Tab(tab)
    }
}

impl Scene {
    pub(crate) fn disconnected(&mut self, owner: &WeakEntity<Desk>, cx: &mut Context<Self>) {
        if self.closing {
            return;
        }
        if let Some((target, request)) = self.pending.as_mut()
            && target.as_ref() == Some(owner)
        {
            *target = None;
            *request = request.disconnected();
        }
        if let Some(page) = self.page.take_if(|page| page.owner.as_ref() == Some(owner)) {
            self.navigation = Some(page.view.update(cx, |pane, cx| pane.retire_machine(cx)));
            self.overlay = None;
            self.machine_target = None;
            self.pending.get_or_insert((None, Request::Open));
            cx.notify();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn losing_a_pending_request_target_only_exposes_the_related_settings_tab() {
        for (request, tab) in [
            (Request::Project("checkout".into()), SettingsTab::Projects),
            (
                Request::Plugin {
                    connection: desktop_core::Client::new("http://127.0.0.1:4100", None)
                        .unwrap()
                        .connection_id(),
                    server: "events".into(),
                },
                SettingsTab::Plugins,
            ),
            (
                Request::Accounts {
                    machine: "machine".into(),
                    harness: "provider".into(),
                },
                SettingsTab::Harnesses,
            ),
            (Request::Claude, SettingsTab::Harnesses),
            (Request::DesktopSetup, SettingsTab::Machines),
            (Request::Tab(SettingsTab::Voice), SettingsTab::General),
            (
                Request::Tab(SettingsTab::Notifications),
                SettingsTab::Notifications,
            ),
        ] {
            assert!(matches!(request.disconnected(), Request::Tab(actual) if actual == tab));
        }
        assert!(matches!(Request::Open.disconnected(), Request::Open));
    }
}
