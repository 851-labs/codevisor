use super::{Catalog, Desk, Overlay, Palette, PaletteScope, Target};
use crate::desk::fleet::PeerAction;
use gpui::{Context, Entity, Window, prelude::*};
use std::{cell::Cell, rc::Rc};

type Targets = Rc<Cell<Vec<Target>>>;

impl Desk {
    pub(super) fn workspace_palette(
        &self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> (Entity<Palette>, Targets) {
        let mut catalog = self.palette_catalog(window, cx);
        let prefix = catalog.sections.len();
        let start = catalog.targets.len();
        self.workspace_destinations(&mut catalog, cx);
        let picker =
            cx.new(|cx| Palette::new(catalog.sections, PaletteScope::Workspace, window, cx));
        let targets = Targets::new(Cell::new(catalog.targets));
        let active = targets.clone();
        cx.subscribe_in(
            &picker,
            window,
            move |desk, picker, _: &crate::picker::RefreshWorkspaces, window, cx| {
                if desk.overlay.as_ref().and_then(Overlay::palette_picker) != Some(picker) {
                    return;
                }
                let mut replacement = Catalog::new(desk.client.is_runner());
                desk.workspace_destinations(&mut replacement, cx);
                let mut old = active.take();
                let selected = picker.read(cx).selected_index();
                let keep = preserved(start, selected, &old, &replacement.targets);
                old.truncate(start);
                old.extend(replacement.targets);
                active.set(old);
                picker.update(cx, |picker, cx| {
                    picker.update_workspaces(prefix, replacement.sections, keep, window, cx)
                });
            },
        )
        .detach();
        (picker, targets)
    }
}

fn preserved(
    start: usize,
    selected: Option<usize>,
    old: &[Target],
    next: &[Target],
) -> Option<usize> {
    let index = selected?;
    if index < start {
        return Some(index);
    }
    let current = old.get(index)?;
    let mut matches=next.iter().enumerate().filter(|(_,row)|match (current,*row) {
        (Target::Workspace(old),Target::Workspace(new))=>old==new,
        (Target::Peer(old),Target::Peer(new))=>old.connection==new.connection &&
            matches!((&old.action,&new.action),(PeerAction::Workspace(a),PeerAction::Workspace(b)) if a==b),
        (Target::Reconnect(old),Target::Reconnect(new))=>old.same_workspace(new),
        (Target::Pending{owner:a,id:x},Target::Pending{owner:b,id:y})=>a==b && x==y,
        _=>false,
    });
    let (position, _) = matches.next()?;
    matches.next().is_none().then_some(start + position)
}

#[cfg(test)]
mod tests {
    use super::super::Target;
    use super::preserved;
    use crate::desk::fleet::{PeerAction, PeerTarget};
    use desktop_core::Client;

    #[test]
    fn workspaces_that_move_retain_focus_and_disappearing_rows_never_choose_a_neighbor() {
        let remote = Client::new("http://localhost:1177", None).unwrap();
        let peer = |c: &Client| {
            Target::Peer(PeerTarget {
                connection: c.connection_id(),
                action: PeerAction::Workspace("same".into()),
            })
        };
        let old = [Target::Workspace("same".into()), peer(&remote)];
        let next = [peer(&remote), Target::Workspace("same".into())];
        assert_eq!(preserved(0, Some(0), &old, &next), Some(1));
        assert_eq!(preserved(0, Some(1), &old, &next), Some(0));
        let replacement = Client::new("http://localhost:1177", None).unwrap();
        assert_eq!(preserved(0, Some(1), &old, &[peer(&replacement)]), None);
        assert_eq!(preserved(0, Some(1), &old, &next[1..]), None);
        assert_eq!(
            preserved(0, Some(1), &old, &[peer(&remote), peer(&remote)]),
            None
        );
        assert_eq!(preserved(1, Some(0), &old, &[]), Some(0));
    }
}
