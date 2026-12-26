mod target;

use super::{Link, supported_url};
use crate::TerminalPane;
use desktop_core::navigation::Machine;
use gpui::{Context, PromptLevel, Window};
pub(super) use target::Target;

impl TerminalPane {
    pub fn with_workspace_machine(mut self, machine: &Machine) -> Self {
        self.session.configure_file_links(machine);
        self.with_server_platform(&machine.platform)
    }

    pub(crate) fn open_link(&self, link: Link, window: &mut Window, cx: &mut Context<Self>) {
        if supported_url(&link.target) {
            cx.open_url(&link.target);
            return;
        }
        let Some(client) = self.session.file_client().cloned() else {
            return;
        };
        let Some(target) = Target::parse(&link.target) else {
            return;
        };
        if !self.focused(window) {
            return;
        }
        let response = window.prompt(
            PromptLevel::Warning,
            target.question(),
            Some(&target.description()),
            &["Cancel", "Open"],
            cx,
        );
        let session = self.session.clone();
        cx.spawn_in(window, async move |this, cx| {
            if response.await != Ok(1) {
                return;
            }
            let valid = desktop_core::background(async move { client.verify_connection().await })
                .await
                .is_ok();
            let result = if valid {
                cx.background_executor()
                    .spawn(async move { target.checked() })
                    .await
            } else {
                Err("Couldn’t verify this terminal’s local server. Reconnect and try again.")
            };
            let _ = this.update_in(cx, |pane, window, cx| {
                if !pane.focused(window) || !pane.session.same_binding(&session) {
                    return;
                }
                match result {
                    Ok(target) => target.open(cx),
                    Err(reason) => {
                        let _response = window.prompt(
                            PromptLevel::Warning,
                            "Couldn’t open terminal link",
                            Some(reason),
                            &["OK"],
                            cx,
                        );
                    }
                }
            });
        })
        .detach();
    }
}
