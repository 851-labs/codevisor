use super::{
    Action, Desk, Location,
    groups::{self, Id},
};
use gpui::{Context, Div, EntityId, Render, Stateful, Window, div, prelude::*, px};
use gpui_component::ActiveTheme;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Target {
    Header(Id),
    Workspace(Id, Location),
    Tab(Location, String),
}

impl Target {
    fn accepts(&self, from: &Self) -> bool {
        if self == from {
            return false;
        }
        match (self, from) {
            (Self::Tab(ws, _), Self::Tab(other, _)) => ws == other,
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

#[derive(Clone)]
struct Drag {
    owner: EntityId,
    from: Target,
    title: String,
}

impl Render for Drag {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .rounded(px(8.))
            .shadow_md()
            .py_1()
            .px_2()
            .bg(cx.theme().background)
            .max_w(px(280.))
            .truncate()
            .child(self.title.clone())
    }
}

impl Desk {
    pub(super) fn draggable(
        &self,
        element: Stateful<Div>,
        target: Target,
        title: String,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        if !self.editable() && !matches!(target, Target::Tab(..)) {
            return element;
        }
        let owner = cx.entity_id();
        let on_move = target.clone();
        let active = self
            .sections
            .drop_target
            .as_ref()
            .filter(|(t, _)| *t == target && cx.has_active_drag());
        let element = if matches!(target, Target::Header(Id::List | Id::Pinned)) {
            element
        } else {
            element.on_drag(
                Drag {
                    owner,
                    from: target.clone(),
                    title,
                },
                |d, _, _, cx| cx.new(|_| d.clone()),
            )
        };
        element
            .on_drag_move::<Drag>(cx.listener(
                move |desk, event: &gpui::DragMoveEvent<Drag>, _, cx| {
                    let drag = event.drag(cx);
                    if drag.owner != owner
                        || !event.bounds.contains(&event.event.position)
                        || !on_move.accepts(&drag.from)
                    {
                        return;
                    }
                    let after = event.event.position.y > event.bounds.center().y;
                    if desk
                        .sections
                        .drop_target
                        .as_ref()
                        .is_none_or(|(t, a)| t != &on_move || *a != after)
                    {
                        desk.sections.drop_target = Some((on_move.clone(), after));
                        cx.notify();
                    }
                },
            ))
            .when_some(active, |d, (_, after)| {
                let line = d.border_color(cx.theme().primary);
                if *after {
                    line.border_b_2()
                } else {
                    line.border_t_2()
                }
            })
            .on_drop(cx.listener(move |desk, drag: &Drag, window, cx| {
                let Some((hover, after)) = desk.sections.drop_target.take() else {
                    return;
                };
                if hover != target || owner != drag.owner || !target.accepts(&drag.from) {
                    return;
                }
                desk.drop_row(&drag.from, &target, after, window, cx);
            }))
    }

    fn drop_row(
        &mut self,
        from: &Target,
        target: &Target,
        after: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match (from, target) {
            (Target::Tab(workspace, source), Target::Tab(_, anchor)) => {
                workspace.active().perform(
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
                id.active()
                    .perform(Action::Move(to.clone(), order), self, window, cx);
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
