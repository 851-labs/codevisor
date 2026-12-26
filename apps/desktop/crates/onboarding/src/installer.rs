use super::Onboarding;
use gpui::{AppContext as _, Context};
use std::process::{Command, Stdio};

#[derive(Default, Debug, PartialEq, Eq)]
pub(crate) enum Installer {
    #[default]
    Idle,
    Opening,
    Waiting,
    Failed(String),
}

impl Installer {
    fn start(&mut self) -> bool {
        if *self == Self::Opening {
            return false;
        }
        *self = Self::Opening;
        true
    }

    fn result(success: bool, stderr: &[u8]) -> Self {
        if success {
            return Self::Waiting;
        }
        let message = String::from_utf8_lossy(stderr);
        let detail = message
            .trim()
            .chars()
            .filter(|c| !c.is_control())
            .take(320)
            .collect::<String>();
        Self::Failed(if detail.is_empty() {
            "Apple’s installer didn’t open. Try again or run xcode-select --install in Terminal."
                .into()
        } else {
            detail
        })
    }

    fn open() -> Self {
        match Command::new("/usr/bin/xcode-select")
            .arg("--install")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .output()
        {
            Ok(output) => Self::result(output.status.success(), &output.stderr),
            Err(error) => Self::result(false, error.to_string().as_bytes()),
        }
    }
}

impl Onboarding {
    pub(crate) fn install_git(&mut self, cx: &mut Context<Self>) {
        if !self.installer.start() {
            return;
        }
        cx.notify();
        let revision = self.revision;
        cx.spawn(async move |weak, cx| {
            let result = cx.background_spawn(async { Installer::open() }).await;
            let _ = weak.update(cx, |pane, cx| {
                if pane.revision == revision {
                    pane.installer = result;
                    cx.notify();
                }
            });
        })
        .detach();
    }
}

#[cfg(test)]
mod tests {
    use super::Installer;

    #[test]
    fn tools_installation_ignores_double_clicks_and_can_retry_after_failure() {
        let mut status = Installer::default();
        assert!(status.start());
        assert!(!status.start());
        let mut failure = Installer::result(false, b"  Installer unavailable.\n");
        assert_eq!(failure, Installer::Failed("Installer unavailable.".into()));
        assert!(failure.start());
        assert_eq!(Installer::result(true, b"opened"), Installer::Waiting);
    }

    #[test]
    fn tools_installation_messages_are_bounded_and_have_a_manual_fallback() {
        assert!(
            matches!(Installer::result(false,b" \n\t"),Installer::Failed(message) if message.contains("xcode-select --install"))
        );
        assert!(
            matches!(Installer::result(false,&[b'x';1024]),Installer::Failed(message) if message.len()==320)
        );
    }
}
