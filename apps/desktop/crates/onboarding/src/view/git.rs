use super::*;

impl View<'_, '_> {
    pub(super) fn git_help(&self) -> Div {
        let revision = self.pane.revision;
        let action = Button::new("git-install-help")
            .large()
            .primary()
            .w_full()
            .label(platform::ACTION)
            .on_click(self.cx.listener(move |pane, _, _, cx| {
                if pane.revision == revision {
                    platform::help(cx);
                }
            }));
        let card = self
            .sheet(
                "git-required",
                icon(IconName::Hammer, 30.),
                platform::TITLE,
                platform::DETAIL,
            )
            .child(self.waiting("Waiting for installation…"))
            .child(action);
        sheet::layout().child(card)
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use gpui::{App, ClipboardItem};

    pub const TITLE: &str = "Codevisor Needs Apple's Developer Tools";
    pub const DETAIL: &str = "They include Git, which Codevisor uses to work with your projects. Run xcode-select --install in Terminal, then follow Apple’s instructions.";
    pub const ACTION: &str = "Copy Install Command";

    pub fn help(cx: &mut App) {
        cx.write_to_clipboard(ClipboardItem::new_string(
            "xcode-select --install".to_owned(),
        ));
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use gpui::App;

    pub const TITLE: &str = "Codevisor Needs Git";
    pub const DETAIL: &str = if cfg!(target_os = "windows") {
        "Codevisor uses Git to work with your projects. Install Git for Windows and make it available from the command line."
    } else {
        "Codevisor uses Git to work with your projects. Install Git with your distribution’s package manager."
    };
    pub const ACTION: &str = "Open Git Installation Guide…";

    pub fn help(cx: &mut App) {
        cx.open_url("https://git-scm.com/downloads");
    }
}
