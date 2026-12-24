use super::Checkout;
use crate::{
    layout::{Layout, LocalTab, Tree},
    profile::{Preview, ServerState},
};
use desktop_core::navigation::{Navigation, Pane};
use desktop_inspector::FilePane;
use std::collections::{HashMap, VecDeque};

pub(super) fn document(pane: &Pane) -> Option<&str> {
    if pane.provider_id != "codevisor"
        || !matches!(pane.pane_type.as_str(), "file" | "markdown")
        || pane.resource_kind.as_deref() != Some("file")
    {
        return None;
    }
    pane.resource_id.as_deref().filter(|s| !s.is_empty())
}

impl Preview {
    pub(super) fn standalone(&self, layout: &Layout) -> bool {
        layout
            .tabs
            .iter()
            .any(|tab| matches!(tab, Tree::Leaf(id) if id == &self.pane))
    }

    pub(in crate::desk) fn matches(&self, nav: &Navigation, workspace: &str) -> bool {
        nav.pane(&self.pane)
            .filter(|p| p.workspace_id == workspace)
            .and_then(document)
            .is_some_and(|path| FilePane::same_path(path, &self.path))
    }
}

impl ServerState {
    pub(in crate::desk) fn preview(&self, workspace: &str) -> Option<&Preview> {
        let preview = self.previews.get(workspace)?;
        preview
            .standalone(self.layouts.get(workspace)?)
            .then_some(preview)
    }

    pub(super) fn pin(&mut self, workspace: &str, pane: &str) -> bool {
        if self.previews.get(workspace).is_some_and(|p| p.pane == pane) {
            self.previews.remove(workspace);
            return true;
        }
        false
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Mode {
    Preview,
    Keep,
    Navigate(String),
    Reveal { line: Option<u32>, rendered: bool },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Request {
    Open {
        path: String,
        mode: Mode,
        checkout: Checkout,
    },
    Rename {
        from: String,
        to: String,
    },
}

#[derive(Default)]
pub(in crate::desk) struct Queue(HashMap<String, VecDeque<Request>>);

impl Queue {
    pub(super) fn enqueue(&mut self, ws: &str, next: Request) -> bool {
        let requests = self.0.entry(ws.into()).or_default();
        if requests.len() > 1
            && matches!(
                requests.back(),
                Some(Request::Open {
                    mode: Mode::Preview,
                    ..
                })
            )
            && matches!(next, Request::Open { .. })
        {
            requests.pop_back();
        }
        requests.push_back(next);
        requests.len() == 1
    }

    pub(super) fn first(&self, ws: &str) -> Option<&Request> {
        self.0.get(ws)?.front()
    }

    pub(super) fn finish(&mut self, ws: &str) {
        if let Some(requests) = self.0.get_mut(ws) {
            requests.pop_front();
            if requests.is_empty() {
                self.0.remove(ws);
            }
        }
    }

    pub(super) fn newer_open(&self, ws: &str) -> bool {
        self.0.get(ws).is_some_and(|queue| {
            queue
                .iter()
                .skip(1)
                .any(|r| matches!(r, Request::Open { .. }))
        })
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Plan<'a> {
    Select(&'a str),
    Retarget(&'a Pane),
    Create(Option<&'a str>),
    Ignore,
}

pub(super) fn plan<'a>(
    nav: &'a Navigation,
    state: &ServerState,
    ws: &str,
    target: &str,
    mode: &Mode,
    checkout: Option<&str>,
) -> Plan<'a> {
    let Some(workspace) = nav.workspace(ws).filter(|w| !w.is_archived) else {
        return Plan::Ignore;
    };
    let matches = |p: &Pane| {
        p.workspace_id == ws
            && p.checkout_id.as_deref() == checkout
            && p.resource_server_id
                .as_deref()
                .is_none_or(|id| id == workspace.server_id)
    };
    let current = state
        .layouts
        .get(ws)
        .and_then(|layout| nav.pane(&layout.focus))
        .filter(|p| p.workspace_id == ws);
    let picker = if let Mode::Navigate(origin) = mode {
        let Some(pane) = nav
            .pane(origin)
            .filter(|p| matches(p) && document(p).is_some())
        else {
            return Plan::Ignore;
        };
        Some(pane)
    } else {
        None
    };
    if let Some(existing) = nav.panes_for(&workspace.id).find(|p| {
        if !matches(p) {
            return false;
        }
        let Some(path) = document(p) else {
            return false;
        };
        if FilePane::same_path(path, target) {
            return true;
        }
        let Some(root) = nav.directory(workspace, Some(p)) else {
            return false;
        };
        FilePane::same_path(&FilePane::resolve_path(root, path), target)
    }) {
        return Plan::Select(&existing.id);
    }
    if let Some(picker) = picker {
        return Plan::Retarget(picker);
    }
    if mode == &Mode::Preview {
        return state
            .preview(ws)
            .filter(|slot| slot.matches(nav, ws))
            .and_then(|slot| nav.pane(&slot.pane))
            .filter(|p| matches(p))
            .map_or(Plan::Create(None), Plan::Retarget);
    }
    Plan::Create(
        current
            .filter(|pane| LocalTab::is_blank(pane))
            .map(|pane| pane.id.as_str()),
    )
}

pub(super) fn apply_write(nav: &mut Navigation, original: Option<&Pane>, updated: Pane) -> bool {
    if let Some(current) = nav.panes.iter_mut().find(|p| p.id == updated.id) {
        if current.workspace_id != updated.workspace_id || current.revision > updated.revision {
            return false;
        }
        if current != &updated
            && !LocalTab::is_blank(current)
            && original.is_none_or(|p| {
                p.resource_id != current.resource_id
                    || p.provider_id != current.provider_id
                    || p.pane_type != current.pane_type
                    || p.checkout_id != current.checkout_id
                    || p.resource_server_id != current.resource_server_id
            })
        {
            return document(current) == document(&updated);
        }
        *current = updated;
    } else if original.is_some() {
        return false;
    } else {
        nav.panes.push(updated);
    }
    nav.normalize();
    true
}

#[cfg(test)]
mod tests;
