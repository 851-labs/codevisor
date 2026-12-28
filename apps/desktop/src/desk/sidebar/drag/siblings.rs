use super::super::{
    Action, Desk, Id, Listing, Row,
    groups::{self, Entry},
    tree,
};
use anyhow::Result;
use desktop_core::{ConnectionId, navigation::Workspace, sections::Order};
use gpui::{App, Context, Window};

#[cfg(test)]
mod tests;

pub(super) fn reorder(
    desk: &mut Desk,
    moving: &Row,
    parent: &Row,
    anchor: &Row,
    after: bool,
    window: &mut Window,
    cx: &mut Context<Desk>,
) {
    if moving.at == anchor.at || !desk.editable() || desk.bots.is_some() {
        return;
    }
    if !available(parent, desk, cx) || !available(anchor, desk, cx) {
        return;
    }

    moving.perform(
        Action::ReorderSibling {
            origin: desk.client.connection_id(),
            parent: parent.clone(),
            anchor: anchor.clone(),
            after,
        },
        desk,
        window,
        cx,
    );
}

impl Desk {
    pub(in crate::desk::sidebar) fn sibling_order(
        &self,
        origin: ConnectionId,
        moving: &Row,
        parent: &Row,
        anchor: &Row,
        after: bool,
        cx: &App,
    ) -> Result<Option<Order>> {
        let Some(active) = self.sidebar_desk(origin, cx) else {
            return Ok(None);
        };
        if !active.visible || active.modal_open() || active.bots.is_some() || !active.editable() {
            return Ok(None);
        }
        if moving.at.connection != self.client.connection_id() || !self.editable() {
            return Ok(None);
        }
        if ![moving, parent, anchor]
            .into_iter()
            .all(|row| available(row, self, cx))
        {
            return Ok(None);
        }

        let listing = self.workspace_listing_for(active, Some(active.sections.limit), cx);
        order(&listing, moving, parent, anchor, after)
    }
}

fn available(row: &Row, desk: &Desk, cx: &App) -> bool {
    row.owner(desk, cx).is_some_and(|owner| {
        owner.offline.is_none()
            && !owner.client.is_runner()
            && !owner.client.is_worktree_preview()
            && !owner.archives.active(&row.at.workspace)
    })
}

fn order(
    listing: &Listing<'_>,
    moving: &Row,
    parent: &Row,
    anchor: &Row,
    after: bool,
) -> Result<Option<Order>> {
    let (Some(moving), Some(parent), Some(anchor)) = (
        moving.workspace_key(),
        parent.workspace_key(),
        anchor.workspace_key(),
    ) else {
        return Ok(None);
    };
    let siblings = children(listing, parent);
    let Some(&source) = siblings.iter().find(|ws| tree::key(ws) == moving) else {
        return Ok(None);
    };
    if moving == anchor || !siblings.iter().any(|ws| tree::key(ws) == anchor) {
        return Ok(None);
    }
    groups::order_among(source, &siblings, anchor, after)
}

fn children<'a>(listing: &Listing<'a>, parent: tree::Key<'_>) -> Vec<&'a Workspace> {
    for group in &listing.groups {
        if group.closed || group.id == Id::Archive {
            continue;
        }
        let mut rows = listing.visible_rows(group);
        if !rows.any(|row| matches!(row.entry, Entry::Workspace(ws) if tree::key(ws) == parent)) {
            continue;
        }
        return rows
            .filter_map(|row| {
                let Entry::Workspace(ws) = row.entry else {
                    return None;
                };
                let owner = listing.tree.parent(tree::key(ws))?;
                (tree::key(owner) == parent).then_some(ws)
            })
            .collect();
    }
    Vec::new()
}
