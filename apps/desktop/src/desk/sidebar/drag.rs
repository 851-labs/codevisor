mod regions;
mod siblings;
mod surface;

use super::{
    Action, Desk, Location, Row,
    groups::{self, Id},
};
use gpui::{Context, Window};
pub(super) use regions::Regions;
pub(super) use surface::{Caption, Surface};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Target {
    Header(Id),
    Workspace(Id, Location),
    Child(Location, Location),
    Tab(Location, String),
}

impl Target {
    fn is_tab(&self) -> bool {
        matches!(self, Self::Tab(..))
    }

    fn accepts(&self, from: &Self) -> bool {
        if self == from {
            return false;
        }
        match (self, from) {
            (Self::Tab(ws, _), Self::Tab(other, _)) => ws == other,
            (Self::Child(parent, _), Self::Child(other, _)) => parent == other,
            (Self::Header(Id::Custom(_)), Self::Header(Id::Custom(_))) => true,
            (Self::Header(Id::Project(_)), Self::Header(Id::Project(_))) => true,
            (Self::Header(to), Self::Header(src)) => to.machine_group() && src.machine_group(),
            (Self::Workspace(to, _) | Self::Header(to), Self::Workspace(src, _)) => {
                *to != Id::Archive && *src != Id::Archive && (!to.nested() || to == src)
            }
            _ => false,
        }
    }
}

impl Desk {
    fn drop_row(
        &mut self,
        source_entry: &regions::Entry,
        placement: &regions::Placement<'_>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let target = &placement.destination.target;
        let after = placement.after;
        let moving = source_entry.row.as_ref();
        let anchor_row = placement.destination.row.as_ref();
        if !self.visible
            || self.bots.is_some()
            || self.modal_open()
            || !source_entry.target.is_tab() && !self.editable()
            || moving
                .into_iter()
                .chain(anchor_row)
                .any(|row| row.owner(self, cx).is_none())
        {
            return;
        }
        match (&source_entry.target, target) {
            (Target::Child(..), Target::Child(..)) => {
                if let (Some(moving), Some(parent), Some(anchor)) =
                    (moving, source_entry.parent.as_ref(), anchor_row)
                {
                    siblings::reorder(self, moving, parent, anchor, after, window, cx);
                }
            }
            (Target::Tab(_, source), Target::Tab(_, anchor)) => {
                let Some(row) = moving else {
                    return;
                };
                row.perform(
                    Action::ReorderTab {
                        source: source.clone(),
                        anchor: anchor.clone(),
                        after,
                    },
                    self,
                    window,
                    cx,
                );
            }
            (Target::Header(Id::Custom(id)), Target::Header(Id::Custom(anchor))) => {
                let data = self.sidebar_sections(cx);
                let mut ids: Vec<_> = data.items.iter().map(|s| s.id).collect();
                if move_next_to(&mut ids, id, anchor, after)
                    && let Some(index) = ids.iter().position(|i| i == id)
                {
                    self.commit_sections(data.reorder(*id, index), None, None, cx);
                }
            }
            (Target::Header(id), Target::Header(anchor)) => {
                let mut keys: Vec<_> = self
                    .listing(cx)
                    .groups
                    .into_iter()
                    .filter(|g| g.id.nested())
                    .map(|g| g.id)
                    .collect();
                if move_next_to(&mut keys, id, anchor, after) {
                    self.edit_sidebar(cx, |state| {
                        super::order::reorder(&mut state.group_order, &keys);
                    });
                }
            }
            (Target::Workspace(old, id), Target::Header(to) | Target::Workspace(to, _)) => {
                let Some(desk) = self
                    .sidebar_desk(id.connection, cx)
                    .filter(|desk| desk.editable())
                else {
                    return;
                };
                let server = &desk.machine.id;
                let listing = self.listing(cx);
                let Some(row) = moving else {
                    return;
                };
                let Some(moving) = listing.groups.iter().find(|g| &g.id == old).and_then(|g| {
                    g.roots
                        .iter()
                        .find(|w| w.id == id.workspace && &w.server_id == server)
                }) else {
                    return;
                };
                let Some(group) = listing.groups.iter().find(|g| &g.id == to) else {
                    return;
                };
                let order = if let Target::Workspace(_, anchor) = target {
                    let Some(destination) = self.sidebar_desk(anchor.connection, cx) else {
                        return;
                    };
                    match groups::order(
                        moving,
                        group,
                        (&destination.machine.id, &anchor.workspace),
                        after,
                    ) {
                        Ok(order) => order,
                        Err(e) => {
                            self.notice = Some(e.to_string());
                            cx.notify();
                            return;
                        }
                    }
                } else {
                    None
                };
                if anchor_row.is_some() && order.is_none() && old == to {
                    return;
                }
                row.perform(Action::Move(to.clone(), order), self, window, cx);
            }
            _ => {}
        }
    }

    pub(super) fn reorder_tab(
        &mut self,
        workspace: &str,
        source: &str,
        anchor: &str,
        after: bool,
        cx: &mut Context<Self>,
    ) {
        let Some(layout) = self.state.layouts.get_mut(workspace) else {
            return;
        };
        let mut ids: Vec<_> = layout
            .tabs
            .iter()
            .map(|t| layout.tab_id(t).to_owned())
            .collect();
        if move_next_to(&mut ids, source, anchor, after) && layout.reorder(ids).is_ok() {
            self.save(cx);
            cx.emit(crate::desk::fleet::PeerUpdate::Sidebar);
            cx.notify();
        }
    }
}

fn move_next_to<T: PartialEq<Q>, Q: ?Sized>(
    items: &mut Vec<T>,
    from: &Q,
    to: &Q,
    after: bool,
) -> bool {
    let Some(i) = items.iter().position(|t| t == from) else {
        return false;
    };
    let Some(j) = items.iter().position(|t| t == to) else {
        return false;
    };
    if i == j {
        return false;
    }
    let destination = j - usize::from(i < j) + usize::from(after);
    if destination == i {
        return false;
    }
    let item = items.remove(i);
    items.insert(destination, item);
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dragging_across_a_tab_preserves_other_tabs_and_ignores_stale_targets() {
        let mut ids = vec!["a", "b", "c"];
        assert!(move_next_to(&mut ids, &"a", &"b", true));
        assert_eq!(ids, ["b", "a", "c"]);
        assert!(move_next_to(&mut ids, &"c", &"a", false));
        assert!(!move_next_to(&mut ids, &"c", &"a", false));
        assert!(!move_next_to(&mut ids, &"c", &"gone", true));
        assert_eq!(ids, ["b", "c", "a"]);
    }
    #[test]
    fn tab_and_workspace_drops_respect_workspace_and_project_boundaries() {
        let local = desktop_core::Client::new("http://127.0.0.1:3000", None)
            .unwrap()
            .connection_id();
        let peer = desktop_core::Client::new("http://127.0.0.1:3001", None)
            .unwrap()
            .connection_id();
        let a = Target::Tab(Location::new(local, "a"), "1".into());
        assert!(!a.accepts(&Target::Tab(Location::new(peer, "a"), "2".into())));
        assert!(!a.accepts(&Target::Tab(Location::new(local, "b"), "2".into())));
        let project = Target::Workspace(Id::Project("p".into()), Location::new(local, "w"));
        assert!(!project.accepts(&Target::Workspace(
            Id::Project("other".into()),
            Location::new(local, "o")
        )));
        assert!(Target::Header(Id::Pinned).accepts(&project));
        assert!(!Target::Header(Id::Archive).accepts(&project));
        assert!(!Target::Header(Id::Pinned).accepts(&a));
    }

    #[test]
    fn profile_headers_reorder_with_machines_but_guest_rows_stay_within_their_profile() {
        let studio = Id::SandboxProfile("studio".into());
        let build = Id::SandboxProfile("build".into());
        let machine = Id::Machine("studio".into());
        let header = Target::Header(studio.clone());
        assert!(header.accepts(&Target::Header(machine.clone())));
        assert!(Target::Header(machine.clone()).accepts(&header));
        assert!(Target::Header(build.clone()).accepts(&header));
        assert!(!Target::Header(Id::Project("studio".into())).accepts(&header));

        let guest =
            |group| Target::Workspace(group, Location::new(groups::tests::connection(), "ws"));
        let row = guest(studio.clone());
        assert!(guest(studio).accepts(&row));
        assert!(header.accepts(&row));
        assert!(!guest(build).accepts(&row));
        assert!(!Target::Header(machine).accepts(&row));
        assert!(Target::Header(Id::Pinned).accepts(&row));
        assert!(!Target::Header(Id::Archive).accepts(&row));
    }
}
