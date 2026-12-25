use super::{PluginApp, PluginTab};
use crate::Line;
use desktop_browser::{BrowserRoute, PluginAppResource, PluginDisplayMode};
use gpui::EntityId;
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct Registry {
    entries: HashMap<String, Entry>,
}

#[derive(Clone)]
pub(super) struct Entry {
    pub app: PluginApp,
    pub row: usize,
    pub mode: PluginDisplayMode,
    pub tab: Option<PluginTab>,
}

pub(super) struct Change {
    pub row: usize,
    pub displaced: Option<PluginApp>,
}

impl Registry {
    pub fn reconcile(&mut self, rows: &[Line], machine: &str) -> bool {
        let had_pip = self.pip().is_some();
        let mut previous = std::mem::take(&mut self.entries);
        for (row, line) in rows.iter().enumerate().rev() {
            if line
                .message()
                .is_some_and(|message| message.turn.item.origin.as_deref() == Some("fork"))
            {
                break;
            }
            let Some(resource) = line.plugin() else {
                continue;
            };
            let app = resource.on_machine(machine);
            let mut entry = previous
                .remove(&app.view_id)
                .filter(|entry| entry.app == app)
                .unwrap_or(Entry {
                    app,
                    row,
                    mode: PluginDisplayMode::Inline,
                    tab: None,
                });
            entry.row = row;
            self.entries.insert(entry.app.view_id.clone(), entry);
        }
        had_pip && self.pip().is_none()
    }

    pub fn get(&self, resource: &PluginAppResource) -> Option<&Entry> {
        self.entries
            .get(&resource.view_id)
            .filter(|entry| &*entry.app == resource)
    }

    pub fn has_tab(&self, resource: &PluginAppResource) -> bool {
        self.get(resource)
            .is_some_and(|entry| entry.mode == PluginDisplayMode::Fullscreen)
    }

    pub fn bind(&mut self, tab: &PluginTab) -> Option<usize> {
        let entry = self.entries.get_mut(&tab.resource.view_id)?;
        if *entry.app != tab.resource
            || entry.mode != PluginDisplayMode::Fullscreen
            || entry.tab.as_ref() == Some(tab)
        {
            return None;
        }
        entry.tab = Some(tab.clone());
        Some(entry.row)
    }

    pub fn card(&self, app: &PluginApp, row: usize) -> Option<&Entry> {
        self.entries
            .get(&app.view_id)
            .filter(|entry| entry.row == row)
    }

    pub fn pip(&self) -> Option<&Entry> {
        self.entries
            .values()
            .find(|entry| entry.mode == PluginDisplayMode::Pip)
    }

    pub fn show(
        &mut self,
        resource: &PluginAppResource,
        mode: PluginDisplayMode,
    ) -> Option<Change> {
        let current = self.get(resource)?;
        if current.mode == mode {
            return None;
        }
        let row = current.row;
        let displaced = if mode == PluginDisplayMode::Pip {
            self.entries
                .values_mut()
                .find(|entry| entry.mode == PluginDisplayMode::Pip)
                .map(|entry| {
                    entry.mode = PluginDisplayMode::Inline;
                    entry.app.clone()
                })
        } else {
            None
        };
        let entry = self.entries.get_mut(&resource.view_id)?;
        entry.mode = mode;
        entry.tab = None;
        Some(Change { row, displaced })
    }
}

pub(super) enum Request<'a> {
    Settings(&'a desktop_browser::PluginSettings),
    Message(&'a str),
    Display(PluginDisplayMode),
}

impl Entry {
    pub fn request<'a>(
        &self,
        sender: EntityId,
        current: Option<EntityId>,
        visible: bool,
        route: &'a BrowserRoute,
    ) -> Option<Request<'a>> {
        if Some(sender) != current || self.mode == PluginDisplayMode::Fullscreen {
            return None;
        }
        match route {
            BrowserRoute::PluginSettings(target) if visible => Some(Request::Settings(target)),
            BrowserRoute::PluginMessage { view_id, text }
                if visible && *view_id == self.app.view_id =>
            {
                Some(Request::Message(text))
            }
            BrowserRoute::PluginDisplay { view_id, mode }
                if *view_id == self.app.view_id
                    && (visible || *mode == PluginDisplayMode::Inline && self.mode == *mode) =>
            {
                Some(Request::Display(*mode))
            }
            _ => None,
        }
    }
}
