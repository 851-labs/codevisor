use super::{Pane, PluginAppRequest, resource_for};
use crate::layout::Layout;
use desktop_core::ConnectionId;
use desktop_transcript::PluginPlacement;

pub(super) fn position(layout: Option<&Layout>, chat: &str, pane: &str) -> PluginPlacement {
    let Some(layout) = layout else {
        return PluginPlacement::Tab;
    };
    if layout.is_floating(pane) {
        PluginPlacement::Floating
    } else if !layout.is_floating(chat)
        && layout
            .tabs
            .iter()
            .any(|tree| tree.contains(chat) && tree.contains(pane))
    {
        PluginPlacement::Split
    } else {
        PluginPlacement::Tab
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Destination {
    Expand,
    Existing(String),
}

pub(super) fn destination<'a>(
    panes: impl Iterator<Item = &'a Pane>,
    machine: &str,
    request: &PluginAppRequest,
    connection: ConnectionId,
) -> Option<Destination> {
    let resource = request.resource();
    let mut matches = panes.filter(|pane| {
        pane.provider_id == "plugin-app" && pane.resource_id.as_ref() == Some(&resource.view_id)
    });
    let Some(existing) = matches.next() else {
        return matches!(request, PluginAppRequest::Expand(_)).then_some(Destination::Expand);
    };
    if matches.next().is_some() || resource_for(existing, machine).as_ref() != Some(resource) {
        return None;
    }
    if let PluginAppRequest::Reveal(target) = request
        && (target.pane != existing.id || target.connection != connection)
    {
        return None;
    }
    Some(Destination::Existing(existing.id.clone()))
}
