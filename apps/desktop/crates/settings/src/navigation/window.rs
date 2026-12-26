use super::{History, Page, SettingsTab::*};
use crate::{FeatureFlags, SettingsPane};
use desktop_core::{Client, ConnectionId};
use gpui::Context;

pub struct WindowNavigation {
    history: History,
    scope: Scope,
}

#[derive(Default)]
struct Scope {
    machine: Option<ConnectionId>,
    projects: Option<ConnectionId>,
    peers: Vec<(String, ConnectionId)>,
}

impl Scope {
    fn current(pane: &SettingsPane) -> Self {
        Self {
            machine: pane.client().map(Client::connection_id),
            projects: pane.projects_client().map(Client::connection_id),
            peers: pane.project_routes.connections(),
        }
    }
}

impl WindowNavigation {
    fn capture(history: &History, scope: Scope) -> Self {
        let history = history.map_pages(|page| {
            Some(match page {
                Page::HarnessAccounts(_) => Page::Tab(Harnesses),
                Page::Native => Page::Tab(Plugins),
                other => other.clone(),
            })
        });
        Self { history, scope }
    }

    fn restore(self, current: Scope, voice: bool) -> History {
        let same_machine = self.scope.machine.is_some() && self.scope.machine == current.machine;
        let same_projects = self.scope.projects.is_some()
            && self.scope.projects == current.projects
            && self.scope.peers == current.peers;
        self.history.map_pages(|page| match page {
            Page::Tab(Voice) if !voice => None,
            Page::Tab(_) => Some(page.clone()),
            Page::Project(_) if same_projects => Some(page.clone()),
            Page::Project(_) => Some(Page::Tab(Projects)),
            _ if same_machine => Some(page.clone()),
            _ => Some(Page::Tab(page.tab())),
        })
    }
}

impl SettingsPane {
    pub fn window_navigation(&self) -> WindowNavigation {
        WindowNavigation::capture(&self.history, Scope::current(self))
    }

    pub fn restore_window_navigation(
        &mut self,
        saved: WindowNavigation,
        reopen: bool,
        cx: &mut Context<Self>,
    ) {
        let voice = self.features(cx).is_some_and(FeatureFlags::voice);
        let history = saved.restore(Scope::current(self), voice);
        for page in history
            .back
            .iter()
            .chain(&history.forward)
            .chain([&history.current])
        {
            if let Page::Plugin(id) = page {
                self.offered_setups.insert(id.clone());
            }
        }
        let changed = self.history.current != history.current;
        self.history = history;
        if reopen && changed {
            self.open_current(cx);
        }
    }
}

#[cfg(test)]
mod tests;
