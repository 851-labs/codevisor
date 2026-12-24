use super::{
    Desk, Pane,
    panes::Content,
    workspace::{Tab, terminal_key},
};
use crate::overlay::Overlay;
mod window;
use desktop_screen::ScreenPane;
use desktop_terminal::TerminalPane;
use gpui::{Context, Entity, PromptButton, PromptLevel, Window, prelude::*};
use uuid::Uuid;
pub(super) use window::DesktopWindow;

impl Desk {
    fn owns_screen(&self, screen: &Entity<ScreenPane>) -> bool {
        self.visible
            && !self.account_visible
            && self.offline.is_none()
            && match &self.overlay {
                Some(overlay) => overlay.contains(screen),
                None => {
                    self.desktop_window
                        .as_ref()
                        .is_some_and(|desktop| desktop.contains(screen))
                        || self.views.values().any(
                            |view| matches!(view, Content::Screen(_, active) if active == screen),
                        )
                }
            }
    }

    pub(super) fn setup_screen(
        &mut self,
        screen: &Entity<ScreenPane>,
        command: Option<&str>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.owns_screen(screen) || !self.client.is_remote() || window.has_active_prompt() {
            return;
        }
        let Some(command) = command else {
            self.machines(false, window, cx);
            if let Some(pane) = self.machines_view.as_ref().and_then(|view| view.upgrade()) {
                pane.update(cx, |machines, cx| machines.show_connected_machine(cx));
            }
            return;
        };
        let response = window.prompt(
            PromptLevel::Warning, "Run desktop setup in a new terminal?",
            Some(&format!("{} requires administrator access to set up screen sharing. Review the command before continuing.\n\n{command}", self.machine.name)),
            &[PromptButton::cancel("Cancel"),PromptButton::new("Run Setup")],
            cx,
        );
        let command = command.to_owned();
        let screen = screen.downgrade();
        let destination = self.destination();
        cx.spawn_in(window, async move |desk, cx| {
            if !matches!(response.await, Ok(1)) {
                return;
            }
            let _ = cx.update(|w, cx| {
                let _ = desk.update(cx, |desk, cx| {
                    if destination != desk.destination()
                        || !screen.upgrade().is_some_and(|view| desk.owns_screen(&view))
                    {
                        return;
                    }
                    desk.open_setup_terminal(command, w, cx);
                });
            });
        })
        .detach();
    }

    fn open_setup_terminal(
        &mut self,
        command: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(workspace) = self.workspace().filter(|ws| !ws.is_archived) {
            let (tab, placement) = Tab::desktop_setup(command);
            self.upsert(
                workspace.id.clone(),
                Uuid::new_v4().to_string(),
                tab,
                placement,
                window,
                cx,
            );
            return;
        }
        // A desktop opened from the machine list may have no active workspace.
        let view = cx.new(|cx| {
            cx.on_release(|term: &mut TerminalPane, _| drop(term.will_delete()))
                .detach();
            TerminalPane::new(
                self.client.clone(),
                Uuid::new_v4().to_string(),
                String::new(),
                window,
                cx,
            )
            .with_server_platform(&self.machine.platform)
        });
        view.update(cx, |term, cx| {
            term.focus(window, cx);
            term.run_when_ready(command);
        });
        self.overlay = Some(Overlay::new(view, 760., 480.));
        cx.notify();
    }

    pub(super) fn finish_setup_terminal(
        &mut self,
        pane: &Pane,
        key: &str,
        command: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.visible
            && !self.modal_open()
            && self
                .workspace()
                .is_some_and(|ws| ws.id == pane.workspace_id && !ws.is_archived)
            && terminal_key(pane, self.machine_id()) == Some(key)
        {
            self.reveal_pane(pane, None, window, cx);
            if let Some(Content::Terminal(actual, term)) = self.views.get(&pane.id)
                && actual == key
            {
                term.read(cx).run_when_ready(command);
                return;
            }
        }
        self.notice = Some("The workspace changed. Desktop setup did not run.".into());
        cx.notify();
    }
}
