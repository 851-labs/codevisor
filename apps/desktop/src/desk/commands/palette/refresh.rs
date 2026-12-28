use super::{Catalog, Command, Desk, Overlay, Palette, PaletteScope, Side, Target};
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
        let state = self.menu_state(cx);
        let mut catalog = self.palette_catalog(window, &state, cx);
        let mut panels = panel_commands(&catalog.targets, |side| {
            self.panels.visible(side, &self.state)
        });
        let prefix = catalog.sections.len();
        let start = catalog.targets.len();
        self.workspace_results(&mut catalog, &state, cx);
        let picker = cx.new(|cx| {
            let mut palette = Palette::new(catalog.sections, PaletteScope::Workspace, window, cx);
            palette.observe_bots(&self.bot_sidebar, cx);
            palette
        });
        let targets = Targets::new(Cell::new(catalog.targets));
        let active = targets.clone();
        cx.subscribe_in(
            &picker,
            window,
            move |desk, picker, _: &crate::picker::RefreshWorkspaces, window, cx| {
                if picker.read(cx).committed()
                    || desk.overlay.as_ref().and_then(Overlay::palette_picker) != Some(picker)
                {
                    return;
                }
                let mut replacement = Catalog::new(desk.client.is_runner());
                desk.workspace_results(&mut replacement, &state, cx);
                let mut old = active.take();
                let changes: Vec<_> = panels
                    .iter_mut()
                    .filter_map(|panel| {
                        let visible = desk.panels.visible(panel.side, &desk.state);
                        panel.update(visible)
                    })
                    .collect();
                let selected = picker
                    .read(cx)
                    .selected_index()
                    .filter(|index| !changes.iter().any(|panel| panel.index == *index));
                let update = refresh_pin(&mut old, |pin| pin.membership(desk, cx));
                let keep = preserved(
                    start,
                    after_update(selected, update),
                    &old,
                    &replacement.targets,
                );
                old.truncate(start);
                old.extend(replacement.targets);
                active.set(old);
                picker.update(cx, |picker, cx| {
                    if let Some((index, pinned)) = update {
                        picker.replace_choice(index, super::super::catalog::pin_choice(pinned, cx));
                    }
                    for panel in changes {
                        let (choice, _) =
                            super::super::catalog::panel_toggle(panel.side, panel.visible, cx);
                        picker.replace_choice(panel.index, choice);
                    }
                    picker.update_workspaces(prefix, replacement.sections, keep, window, cx)
                });
            },
        )
        .detach();
        (picker, targets)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct PanelCommand {
    index: usize,
    side: Side,
    visible: bool,
}

impl PanelCommand {
    fn update(&mut self, visible: bool) -> Option<Self> {
        if self.visible == visible {
            return None;
        }
        self.visible = visible;
        Some(*self)
    }
}

fn panel_commands(targets: &[Target], visible: impl Fn(Side) -> bool) -> Vec<PanelCommand> {
    targets
        .iter()
        .enumerate()
        .filter_map(|(index, target)| {
            let side = match target {
                Target::Command(Command::ToggleSidebar) => Side::Sidebar,
                Target::Command(Command::ToggleInspector) => Side::Inspector,
                _ => return None,
            };
            Some(PanelCommand {
                index,
                side,
                visible: visible(side),
            })
        })
        .collect()
}

fn after_update(selected: Option<usize>, update: Option<(usize, bool)>) -> Option<usize> {
    selected.filter(|index| update.is_none_or(|(changed, _)| *index != changed))
}

fn refresh_pin(
    targets: &mut [Target],
    membership: impl FnOnce(&crate::desk::sidebar::WorkspacePin) -> Option<bool>,
) -> Option<(usize, bool)> {
    let (index, pin) = targets.iter_mut().enumerate().find_map(|(index, target)| {
        if let Target::Pin(pin) = target {
            Some((index, pin))
        } else {
            None
        }
    })?;
    let pinned = membership(pin)?;
    if pin.was_pinned == pinned {
        return None;
    }
    pin.was_pinned = pinned;
    Some((index, pinned))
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
        (Target::Command(old), Target::Command(new)) => old == new,
        (Target::Bot(old),Target::Bot(new))=>old==new,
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
    use super::{Command, Side, after_update, panel_commands, preserved, refresh_pin};
    use crate::desk::fleet::{PeerAction, PeerTarget};
    use crate::desk::sidebar::WorkspacePin;
    use desktop_core::Client;

    #[test]
    fn a_navigation_result_stays_highlighted_as_the_workspace_count_changes() {
        let command = || Target::Command(Command::NextWorkspace);
        let old = [Target::Workspace("First".into()), command()];
        let next = [
            Target::Workspace("Second".into()),
            Target::Workspace("First".into()),
            command(),
        ];
        assert_eq!(preserved(0, Some(1), &old, &next), Some(2));
        assert_eq!(preserved(0, Some(1), &old, &next[..2]), None);
        assert_eq!(preserved(0, Some(1), &old, &[command(), command()]), None);
    }

    #[test]
    fn crossing_a_docking_threshold_only_reverses_the_affected_panel_command() {
        let catalog = [
            Target::Command(Command::NewChat),
            Target::Command(Command::ToggleSidebar),
            Target::Workspace("Show Inspector".into()),
            Target::Command(Command::ToggleInspector),
        ];
        let mut panels = panel_commands(&catalog, |side| side == Side::Sidebar);
        assert_eq!(panels.len(), 2);
        assert_eq!(panels[0].index, 1);
        assert_eq!(panels[1].index, 3);
        assert!(panels[1].update(false).is_none());
        let change = panels[0].update(false).unwrap();
        assert_eq!(change.side.action_title(change.visible), "Show Sidebar");
        assert!(panels[0].update(false).is_none());
        let change = panels[0].update(true).unwrap();
        assert_eq!(change.side.action_title(change.visible), "Hide Sidebar");
        let change = panels[1].update(true).unwrap();
        assert_eq!(change.side.action_title(change.visible), "Hide Inspector");
        assert_eq!(panel_commands(&catalog[..3], |_| false).len(), 1);
    }

    #[test]
    fn reversing_a_pin_command_requires_fresh_selection_without_moving_other_targets() {
        let mut catalog = [
            Target::Rename("ws".into()),
            Target::Pin(WorkspacePin::sample(false)),
        ];
        let update = refresh_pin(&mut catalog, |_| Some(true));
        assert_eq!(update, Some((1, true)));
        assert_eq!(after_update(Some(1), update), None);
        assert_eq!(after_update(Some(0), update), Some(0));
        assert_eq!(after_update(None, update), None);
        assert!(matches!(&catalog[1],Target::Pin(pin) if pin.was_pinned));
        assert_eq!(refresh_pin(&mut catalog, |_| Some(true)), None);
        assert_eq!(refresh_pin(&mut catalog, |_| None), None);
        assert_eq!(after_update(Some(1), None), Some(1));
        assert_eq!(refresh_pin(&mut catalog, |_| Some(false)), Some((1, false)));
    }

    #[test]
    fn bot_selection_follows_a_unique_active_registration_and_never_a_replacement() {
        let client = Client::new("http://localhost:1177", None).unwrap();
        let replacement = Client::new("http://localhost:1177", None).unwrap();
        let key = desktop_bots::BotIdentity {
            machine_id: "machine".into(),
            connection: client.connection_id(),
            id: "garden".into(),
            session_id: "home".into(),
        };
        let original = || Target::Bot(key.clone());
        let old = [original()];
        let moved = [Target::Workspace("garden".into()), original()];
        assert_eq!(preserved(0, Some(0), &old, &moved), Some(1));
        assert_eq!(preserved(0, Some(0), &old, &[original(), original()]), None);
        for other in [
            desktop_bots::BotIdentity {
                connection: replacement.connection_id(),
                ..key.clone()
            },
            desktop_bots::BotIdentity {
                machine_id: "second".into(),
                ..key.clone()
            },
            desktop_bots::BotIdentity {
                id: "second".into(),
                ..key.clone()
            },
            desktop_bots::BotIdentity {
                session_id: "second".into(),
                ..key.clone()
            },
        ] {
            assert_eq!(preserved(0, Some(0), &old, &[Target::Bot(other)]), None);
        }
    }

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
