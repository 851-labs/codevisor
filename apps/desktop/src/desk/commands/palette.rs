use super::{Command, Desk};
use crate::{
    desk::panels::Side,
    overlay::Overlay,
    picker::{Choice, Palette, PaletteScope, Pick, Section},
};
use desktop_core::ConnectionId;
use desktop_inspector::InspectorTab;
use gpui::{Action, App, Context, FocusHandle, Window};
use gpui_kit_assets::IconName;
use uuid::Uuid;
mod refresh;

pub(super) enum Target {
    Command(Command),
    Pin(crate::desk::sidebar::WorkspacePin),
    Restore(Box<crate::desk::workspace::WorkspaceEdit>),
    Rename(String),
    RenameChat(String),
    Inspector(InspectorTab),
    Document(desktop_inspector::Document),
    Pane(FocusHandle, Box<dyn Action>),
    Workspace(String),
    Reconnect(crate::profile::sidebar::workspaces::Request),
    Pending { owner: ConnectionId, id: Uuid },
    Bot(desktop_bots::BotIdentity),
    Peer(crate::desk::fleet::PeerTarget),
}

impl Target {
    fn supported_on_runner(&self) -> bool {
        match self {
            Self::Command(command) => command.supported_on_runner(),
            Self::Restore(_) | Self::Rename(_) | Self::Pane(..) => false,
            Self::Inspector(tab) => tab.supported_on_runner(),
            Self::Pin(_)
            | Self::RenameChat(_)
            | Self::Document(_)
            | Self::Workspace(_)
            | Self::Reconnect(_)
            | Self::Pending { .. }
            | Self::Bot(_)
            | Self::Peer(_) => true,
        }
    }

    fn selected<'a>(targets: &'a [Self], event: &Pick, same_pane: bool) -> Option<&'a Self> {
        let Pick::Selected(index) = event else {
            return None;
        };
        targets
            .get(*index)
            .filter(|target| same_pane || target.independent_of_pane())
    }

    fn independent_of_pane(&self) -> bool {
        use Command::*;
        matches!(
            self,
            Self::Command(
                NewChat | NewBot | NewProject | Settings | ToggleSidebar | ShowSettings(_)
            ) | Self::Workspace(_)
                | Self::Reconnect(_)
                | Self::Pending { .. }
                | Self::Bot(_)
                | Self::Peer(_)
        )
    }
}

pub(super) type Entry = (Choice, Target);

pub(super) struct Catalog {
    runner: bool,
    sections: Vec<Section>,
    targets: Vec<Target>,
}

impl Catalog {
    pub(super) fn developer(&mut self, title: Option<&str>, cx: &App) {
        if let Some(title) = title {
            let (item, target) = command(Command::ToggleDebug, title, IconName::Activity, cx);
            self.section("Developer", [(item.alias("Toggle Debug Overlay"), target)]);
        }
    }

    pub(super) fn new(runner: bool) -> Self {
        Self {
            runner,
            sections: Vec::new(),
            targets: Vec::new(),
        }
    }

    pub(super) fn section(
        &mut self,
        title: impl Into<String>,
        entries: impl IntoIterator<Item = Entry>,
    ) {
        let choices: Vec<_> = entries
            .into_iter()
            .filter(|(_, target)| !self.runner || target.supported_on_runner())
            .map(|(choice, target)| {
                self.targets.push(target);
                choice
            })
            .collect();
        if !choices.is_empty() {
            self.sections.push(Section {
                title: title.into(),
                choices,
            });
        }
    }
}

pub(crate) fn application_palette(
    projects: bool,
    debug_title: Option<&str>,
    cx: &App,
) -> (Vec<Section>, impl Fn(&Pick) -> Option<Command> + use<>) {
    let mut catalog = Catalog::new(false);
    catalog.section("General", super::catalog::application(projects, cx));
    catalog.developer(debug_title, cx);
    (catalog.sections, move |event| {
        match Target::selected(&catalog.targets, event, true) {
            Some(Target::Command(command)) => Some(*command),
            _ => None,
        }
    })
}

pub(in crate::desk) fn shortcut(
    action: &dyn Action,
    cx: &App,
) -> Option<gpui::KeybindingKeystroke> {
    cx.key_bindings()
        .borrow()
        .bindings_for_action(action)
        .rev()
        .find_map(|binding| match binding.keystrokes() {
            [key] => Some(key.clone()),
            _ => None,
        })
}

pub(super) fn choice(action: &dyn Action, title: &str, icon: IconName, cx: &App) -> Choice {
    Choice::new(title, icon).shortcut(shortcut(action, cx))
}

pub(super) fn command(command: Command, title: &str, icon: IconName, cx: &App) -> Entry {
    (choice(&command, title, icon, cx), Target::Command(command))
}

impl Desk {
    pub fn toggle_command_palette(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(overlay) = &self.overlay {
            if let Some(picker) = overlay.palette_picker() {
                picker.update(cx, |_, cx| cx.emit(Pick::Cancel));
            }
            return;
        }
        if self.account_visible {
            return;
        }
        let focus = window.focused(cx);
        let workspace = self.state.selected.clone();
        let pane = self.layout().map(|layout| layout.focus.clone());
        let launch = self.selected_launch();
        let (picker, targets) = self.workspace_palette(window, cx);
        cx.subscribe_in(
            &picker,
            window,
            move |this, picker, event: &Pick, window, cx| {
                if this.overlay.as_ref().and_then(Overlay::palette_picker) != Some(picker) {
                    return;
                }
                this.overlay = None;
                cx.notify();
                if !this.visible || this.modal_open() {
                    return;
                }
                let same_pane = this.state.selected == workspace
                    && this.selected_launch() == launch
                    && this.layout().map(|layout| layout.focus.as_str()) == pane.as_deref();
                if let Some(previous) = focus
                    .as_ref()
                    .filter(|handle| same_pane && handle.is_rendered(window))
                {
                    previous.focus(window, cx);
                } else {
                    this.focus_current(window, cx);
                }
                if let Some(target) = Target::selected(&targets.take(), event, same_pane) {
                    this.run_palette_target(target, window, cx);
                }
            },
        )
        .detach();
        self.overlay = Some(Overlay::palette(picker, cx));
        cx.notify();
    }

    fn run_palette_target(&mut self, target: &Target, window: &mut Window, cx: &mut Context<Self>) {
        if self.client.is_runner() && !target.supported_on_runner() {
            return;
        }
        match target {
            Target::Command(command) => {
                if self.menu_state(cx).allows(*command) {
                    self.perform(*command, window, cx);
                }
            }
            Target::Pin(pin) => {
                if self.menu_state(cx).allows(Command::Pin) {
                    pin.activate(self, window, cx);
                }
            }
            Target::Restore(edit) => {
                if self
                    .workspace()
                    .is_some_and(|ws| ws.id == edit.workspace.id)
                {
                    self.restore_workspace((**edit).clone(), window, cx);
                }
            }
            Target::RenameChat(id) => self.rename_chat(id, window, cx),
            Target::Rename(id) => {
                if self.nav.workspace(id).is_some_and(|ws| !ws.is_archived) {
                    self.rename_workspace(id, window, cx);
                }
            }
            Target::Inspector(tab) => {
                self.panel_visibility(Side::Inspector, true, window, cx);
                if let Some(details) = &self.inspector {
                    details
                        .view
                        .update(cx, |view, cx| view.select(*tab, window, cx));
                }
            }
            Target::Document(action) => {
                self.dispatch_document(*action, window, cx);
            }
            Target::Pane(focus, action) => {
                let source = cx.weak_entity();
                let destination = self.destination();
                let focus = focus.clone();
                let action = action.boxed_clone();
                window.defer(cx, move |window, cx| {
                    let Some(source) = source.upgrade() else {
                        return;
                    };
                    let desk = source.read(cx);
                    if desk.visible
                        && !desk.modal_open()
                        && desk.selected_launch().is_none()
                        && desk.destination() == destination
                        && focus.is_rendered(window)
                    {
                        focus.dispatch_action(action.as_ref(), window, cx);
                    }
                });
            }
            Target::Workspace(id) => {
                if self
                    .nav
                    .workspace(id)
                    .is_some_and(|ws| !ws.is_archived && ws.server_id == self.machine.id)
                {
                    self.pick_workspace(id, window, cx);
                }
            }
            Target::Pending { owner, id } => self.open_pending(*owner, *id, window, cx),
            Target::Reconnect(request) => {
                cx.emit(crate::desk::DeskEvent::ReconnectWorkspace(request.clone()))
            }
            Target::Bot(key) => {
                if self
                    .machine_for(key.connection)
                    .is_some_and(|m| m.id == key.machine_id)
                {
                    self.bot_sidebar.update(cx, |sidebar, cx| {
                        if sidebar.is_current_destination(key) {
                            sidebar.open_destination(key.connection, &key.session_id, cx);
                        }
                    });
                }
            }
            Target::Peer(target) => self.send_to_peer(target.clone(), cx),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runner_palette_keeps_local_and_peer_choices_aligned_after_removing_server_actions() {
        use crate::desk::fleet::{PeerAction, PeerTarget};
        let connection = desktop_core::Client::new("http://127.0.0.1", None)
            .unwrap()
            .connection_id();
        let launch = Uuid::from_u128(7);
        let item = |target| (Choice::new("item", IconName::Search), target);
        let mut catalog = Catalog::new(true);
        catalog.section("Chat", [item(Target::RenameChat("chat".into()))]);
        catalog.section(
            "Workspace",
            [
                item(Target::Rename("ws".into())),
                item(Target::Pin(crate::desk::sidebar::WorkspacePin::sample(
                    false,
                ))),
                item(Target::Command(Command::Archive)),
            ],
        );
        catalog.section(
            "General",
            [
                item(Target::Command(Command::NewBot)),
                item(Target::Command(Command::NewChat)),
                item(Target::Command(Command::NewProject)),
                item(Target::Command(Command::Settings)),
            ],
        );
        catalog.section(
            "Go to Workspace",
            [
                item(Target::Pending {
                    owner: connection,
                    id: launch,
                }),
                item(Target::Peer(PeerTarget {
                    connection,
                    action: PeerAction::Workspace("docs".into()),
                })),
            ],
        );
        catalog.section(
            "Go to Bot",
            [item(Target::Bot(desktop_bots::BotIdentity {
                machine_id: "server".into(),
                connection,
                session_id: "bot".into(),
                id: "garden".into(),
            }))],
        );

        assert_eq!(catalog.sections[0].title, "Chat");
        assert_eq!(catalog.sections[1].title, "Workspace");
        assert_eq!(catalog.sections[2].choices.len(), 2);
        let pick = |index| Target::selected(&catalog.targets, &Pick::Selected(index), true);
        assert!(matches!(pick(0), Some(Target::RenameChat(id)) if id=="chat"));
        assert!(Target::selected(&catalog.targets, &Pick::Selected(0), false).is_none());
        assert!(matches!(pick(1), Some(Target::Pin(pin)) if !pin.was_pinned));
        assert!(Target::selected(&catalog.targets, &Pick::Selected(1), false).is_none());
        assert!(matches!(pick(2), Some(Target::Command(Command::Archive))));
        assert!(matches!(pick(3), Some(Target::Command(Command::NewChat))));
        assert!(matches!(pick(4), Some(Target::Command(Command::Settings))));
        assert!(matches!(
            Target::selected(&catalog.targets, &Pick::Selected(5), false),
            Some(Target::Pending { owner, id }) if *owner == connection && *id == launch
        ));
        assert!(matches!(pick(6), Some(Target::Peer(peer)) if peer.connection == connection));
        assert!(matches!(pick(7), Some(Target::Bot(key)) if key.session_id == "bot"));
        assert!(pick(8).is_none());
    }

    #[test]
    fn stale_pane_actions_cannot_close_or_archive_a_different_workspace() {
        let targets = [
            Target::Command(Command::Close),
            Target::Command(Command::Archive),
            Target::Workspace("docs".into()),
            Target::Command(Command::CloseTab),
            Target::Restore(Box::new(
                crate::desk::workspace::WorkspaceEdit::archived_sample(),
            )),
        ];
        assert!(!targets[4].supported_on_runner());
        for index in [0, 1, 3, 4] {
            assert!(Target::selected(&targets, &Pick::Selected(index), true).is_some());
            assert!(Target::selected(&targets, &Pick::Selected(index), false).is_none());
        }
        assert!(
            matches!(Target::selected(&targets, &Pick::Selected(2), false), Some(Target::Workspace(id)) if id == "docs")
        );
        assert!(Target::selected(&targets, &Pick::Cancel, true).is_none());
    }
}
