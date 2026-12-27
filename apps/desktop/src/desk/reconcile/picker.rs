use super::{Desk, Layout, LocalTab, Navigation, ServerState, Workspace, supported, workspace};
use std::collections::HashSet;

impl Desk {
    pub(super) fn tab_host(&self) -> bool {
        !self.loading
            && self.owner.server == self.machine.id
            && self.owner.instance() == self.machine.machine_id.as_deref()
            && self.client.matches_server(
                &self.machine.id,
                self.owner.instance(),
                self.owner.device(),
            )
            && (!self.client.is_relayed() || self.routes.approved(&self.machine.id, &self.client))
    }

    pub(in crate::desk) fn tab_workspace(&self, id: &str) -> Option<&Workspace> {
        self.offline
            .is_none()
            .then(|| self.local_tab_workspace(id))
            .flatten()
    }

    pub(in crate::desk) fn local_tab_workspace(&self, id: &str) -> Option<&Workspace> {
        if self.loading || self.client.is_worktree_preview() || self.archives.active(id) {
            return None;
        }
        if self.client.is_runner() {
            return crate::desk::runner::workspace(&self.nav, self.client.runner_device()?, id);
        }
        if !self.tab_host() {
            return None;
        }
        active(&self.nav, &self.machine.id, id)
    }

    pub(in crate::desk) fn ensure_workspace_picker(&mut self) {
        if self.layout().and_then(Layout::active).is_none() && self.tab_host() {
            self.state
                .ensure_picker(&mut self.nav, Some(&self.machine.id));
        }
    }
}

fn active<'a>(nav: &'a Navigation, server: &str, id: &str) -> Option<&'a Workspace> {
    let mut matches = nav
        .workspaces
        .iter()
        .filter(|ws| ws.id.eq_ignore_ascii_case(id));
    let ws = matches.next()?;
    (!ws.is_archived
        && ws.id == id
        && !id.trim().is_empty()
        && !server.trim().is_empty()
        && ws.server_id == server
        && matches.next().is_none())
    .then_some(ws)
}

impl ServerState {
    pub(super) fn ensure_picker(&mut self, nav: &mut Navigation, server: Option<&str>) -> bool {
        let Some(id) = self.selected.as_deref() else {
            return false;
        };
        if self.layouts.get(id).and_then(Layout::active).is_some() {
            return false;
        }
        let Some(ws) = server.and_then(|host| active(nav, host, id)) else {
            return false;
        };
        if nav
            .project(&ws.project_id)
            .is_some_and(|project| project.is_bot)
            || nav.panes_for(id).any(supported)
        {
            return false;
        }
        let tab = LocalTab::placeholder(ws);
        self.layouts
            .entry(id.into())
            .or_default()
            .reconcile([tab.id.as_str()]);
        nav.panes.push(tab.pane());
        self.local_tabs.push(tab);
        true
    }

    pub(super) fn reconcile_pickers(
        &mut self,
        nav: &Navigation,
        server: Option<&str>,
        runner: Option<&str>,
        reserved: impl Fn(&str) -> bool,
        remap: &mut impl FnMut(&str, &str, &str),
    ) {
        let mut seen = HashSet::new();
        let mut consumed = HashSet::new();
        let mut siblings = HashSet::new();
        if self.local_tabs.iter().any(LocalTab::is_placeholder) {
            siblings.extend(
                self.local_tabs
                    .iter()
                    .filter(|tab| tab.subagent.is_none())
                    .map(|tab| tab.id.clone()),
            );
        }
        self.local_tabs.retain_mut(|tab| {
            if let Some(device) = runner {
                return !tab.is_placeholder()
                    && crate::desk::runner::workspace(nav, device, &tab.workspace).is_some();
            }
            let Some(ws) = server.and_then(|host| active(nav, host, &tab.workspace)) else {
                return false;
            };
            if !tab.is_placeholder() {
                return true;
            }
            if !tab.belongs_to(ws)
                || !seen.insert(&ws.id)
                || nav.project(&ws.project_id).is_some_and(|p| p.is_bot)
            {
                return false;
            }
            if reserved(&tab.id) {
                return true;
            }
            let Some(pane) = nav
                .panes_for(&ws.id)
                .filter(|p| p.workspace_id == ws.id && !LocalTab::matches(p) && supported(p))
                .min_by_key(|p| !workspace::is_primary(ws, p))
            else {
                return true;
            };
            let Some(layout) = self.layouts.get_mut(&ws.id) else {
                return false;
            };
            let Some(tree) = layout.tabs.iter().find(|tree| tree.contains(&tab.id)) else {
                return false;
            };
            let mut leaves = Vec::new();
            tree.leaves(&mut leaves);
            let occupied = nav.panes.iter().any(|p| {
                !LocalTab::matches(p) && leaves.iter().any(|id| p.id.eq_ignore_ascii_case(id))
            });
            let split = leaves.len() > 1;
            if occupied || leaves.iter().any(|id| !siblings.contains(*id)) {
                if split {
                    tab.make_explicit();
                }
                return split;
            }
            if leaves.iter().any(|id| reserved(id)) {
                return true;
            }
            if layout.tabs.iter().any(|tree| tree.contains(&pane.id)) {
                return false;
            }
            let target = layout.tab_focus(tree).to_owned();
            layout.replace_leaf(&target, &pane.id);
            remap(&ws.id, &target, &pane.id);
            if target == tab.id {
                return false;
            }
            tab.make_explicit();
            consumed.insert(target);
            true
        });
        if !consumed.is_empty() {
            self.local_tabs.retain(|tab| !consumed.contains(&tab.id));
        }
    }
}
