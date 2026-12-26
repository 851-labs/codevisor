use super::{Action, Ui};
use gpui::{Div, Global, prelude::*};

#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub enum PreviewStatus {
    #[default]
    Off,
    Opening,
    Ready,
    Unavailable,
    Clearing,
    CleanupFailed,
}

impl Global for PreviewStatus {}

fn detail(enabled: bool, status: PreviewStatus) -> &'static str {
    use PreviewStatus::*;
    match (enabled, status) {
        (true, Opening | Off) => "Opening encrypted storage…",
        (true, Unavailable) => {
            "Using memory only. Check your system credential store and profile folder, then turn this off and on to retry."
        }
        (_, Clearing) | (false, Ready | Opening) => "Removing saved messages and their key…",
        (_, CleanupFailed) => {
            "Couldn’t finish removing saved previews. Check your credential store and profile folder, then reopen the app to retry."
        }
        (true, Ready) => {
            "Keep encrypted excerpts on this device for up to 30 days. Turning this off or signing out clears them."
        }
        (false, _) => {
            "Show recent messages while chats reload after restart. Requires the system credential store."
        }
    }
}

pub(super) fn row(ui: &Ui) -> Div {
    let title = "Save chat previews";
    let enabled = ui.pane.preferences.save_chat_previews;
    let status = ui
        .cx
        .try_global::<PreviewStatus>()
        .copied()
        .unwrap_or_default();
    let action = Action::preference(move |p| p.save_chat_previews = !enabled);
    let action = if enabled {
        action
    } else {
        action.review(
            "Save encrypted chat previews on this device?",
            "Keep text from up to 64 chats on verified machines for 30 days after you open them. This profile stores up to 4 MiB and keeps the key in your system credential store. Attachments and tool output are excluded.",
            "Enable",
        )
    };
    ui.line(title, detail(enabled, status)).child(ui.toggle(
        "save-chat-previews",
        title,
        enabled,
        action,
    ))
}

#[cfg(test)]
mod tests {
    use super::{PreviewStatus::*, detail};
    use crate::SettingsPreferences;
    #[test]
    fn existing_profiles_stay_memory_only_until_enabled() {
        let mut settings: SettingsPreferences = serde_json::from_str("{}").unwrap();
        assert!(!settings.save_chat_previews);
        settings.save_chat_previews = true;
        let encoded = serde_json::to_string(&settings).unwrap();
        assert!(
            serde_json::from_str::<SettingsPreferences>(&encoded)
                .unwrap()
                .save_chat_previews
        );
        assert!(detail(true, Unavailable).contains("memory only"));
        assert!(detail(false, CleanupFailed).contains("retry"));
        assert!(detail(true, Ready).contains("encrypted"));
    }
}
