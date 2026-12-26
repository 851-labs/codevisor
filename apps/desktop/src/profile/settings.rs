use super::Profile;
use desktop_settings::SettingsPreferences;
use gpui::{Context, EventEmitter};

impl EventEmitter<SettingsPreferences> for Profile {}

impl Profile {
    pub(crate) fn change_settings(
        &mut self,
        cx: &mut Context<Self>,
        change: impl FnOnce(&mut SettingsPreferences),
    ) {
        let previews = self.preferences.settings.save_chat_previews;
        if let Some(settings) = self.save_settings(change) {
            if previews != settings.save_chat_previews {
                self.previews.set_enabled(settings.save_chat_previews);
                if previews {
                    desktop_transcript::clear_transcript_previews(cx);
                }
            }
            cx.emit(settings);
        }
    }

    fn save_settings(
        &mut self,
        change: impl FnOnce(&mut SettingsPreferences),
    ) -> Option<SettingsPreferences> {
        let mut settings = self.preferences.settings.clone();
        change(&mut settings);
        if self.preferences.settings == settings {
            return None;
        }
        self.preferences.settings = settings.clone();
        self.save();
        Some(settings)
    }
}

#[cfg(test)]
mod tests {
    use super::Profile;

    #[tokio::test]
    async fn an_open_settings_view_can_follow_suppression_before_the_next_edit()
    -> anyhow::Result<()> {
        let directory = tempfile::tempdir()?;
        let (mut profile, writer) = Profile::open(directory.path().into())?;
        let mut general = profile
            .save_settings(|settings| {
                settings.confirm_before_closing_working_chat = false;
            })
            .unwrap();
        assert!(!general.confirm_before_closing_working_chat);
        assert!(general.confirm_before_quitting);
        general.confirm_before_quitting = false;
        assert!(
            profile
                .save_settings(|settings| *settings = general)
                .is_some()
        );
        assert!(
            profile
                .save_settings(|settings| settings.confirm_before_quitting = false)
                .is_none()
        );
        profile.flush().await?;
        drop(profile);
        writer.finish().await;
        let (profile, writer) = Profile::open(directory.path().into())?;
        let settings = &profile.preferences.settings;
        assert!(!settings.confirm_before_closing_working_chat);
        assert!(!settings.confirm_before_quitting);
        drop(profile);
        writer.finish().await;
        Ok(())
    }
}
