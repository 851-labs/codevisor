use super::*;

impl View<'_, '_> {
    pub(super) fn git_help(&self) -> Div {
        let revision = self.pane.revision;
        let action = Button::new("git-install-help")
            .large()
            .primary()
            .w_full()
            .label(platform::ACTION)
            .disabled(platform::opening(self.pane))
            .on_click(self.cx.listener(move |pane, _, _, cx| {
                if pane.revision == revision {
                    platform::help(pane, cx);
                }
            }));
        let card = self
            .sheet(
                "git-required",
                icon(IconName::Hammer, 30.),
                platform::TITLE,
                platform::DETAIL,
            )
            .children(platform::status(self))
            .child(action);
        sheet::layout().child(card)
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use crate::installer::Installer;

    pub const TITLE: &str = "Codevisor Needs Apple's Developer Tools";
    pub const DETAIL: &str = "They include Git, which Codevisor uses to work with your projects.";
    pub const ACTION: &str = "Install";

    pub fn opening(pane: &Onboarding) -> bool {
        pane.installer == Installer::Opening
    }

    pub fn help(pane: &mut Onboarding, cx: &mut Context<Onboarding>) {
        pane.install_git(cx);
    }

    pub fn status(view: &View<'_, '_>) -> Option<AnyElement> {
        match &view.pane.installer {
            Installer::Idle | Installer::Opening => None,
            Installer::Waiting => {
                Some(view.waiting("Waiting for installation…").into_any_element())
            }
            Installer::Failed(message) => Some(
                div()
                    .id("git-installer-error")
                    .role(Role::Alert)
                    .aria_label(message.clone())
                    .text_color(view.cx.theme().danger)
                    .text_center()
                    .text_size(px(12.))
                    .max_w_full()
                    .child(message.clone())
                    .into_any_element(),
            ),
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::*;

    pub const TITLE: &str = "Codevisor Needs Git";
    pub const DETAIL: &str = if cfg!(target_os = "windows") {
        "Codevisor uses Git to work with your projects. Install Git for Windows and make it available from the command line."
    } else {
        "Codevisor uses Git to work with your projects. Install Git with your distribution’s package manager."
    };
    pub const ACTION: &str = "Open Git Installation Guide…";

    pub fn opening(_: &Onboarding) -> bool {
        false
    }
    pub fn status(view: &View<'_, '_>) -> Option<AnyElement> {
        Some(view.waiting("Waiting for installation…").into_any_element())
    }
    pub fn help(_: &mut Onboarding, cx: &mut Context<Onboarding>) {
        cx.open_url("https://git-scm.com/downloads");
    }
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn local_git_check_offers_the_apple_installer() {
    assert_eq!(platform::ACTION, "Install");
}
