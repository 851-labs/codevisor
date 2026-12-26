use super::{Shell, appearance};
use gpui::{Context, Window, prelude::*};

impl Shell {
    pub(super) fn reset(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.resetting && self.reset_error.is_none() {
            return;
        }
        self.close_settings(cx);
        self.resetting = true;
        self.stop_project_sync(cx);
        self.save_bounds = None;
        self.restoring_cloud = None;
        if let Some(account) = &self.account {
            account.update(cx, |account, cx| account.cancel_restore(cx));
        }
        self.reset_error = None;
        let profile = self.profile.read(cx);
        let directory = profile.directory.clone();
        let browser = (!profile.reset_pending()).then(|| {
            directory
                .checked()
                .map(|root| desktop_browser::BrowserProfile::preflight_reset_local(root, cx))
        });
        desktop_ui::run_in(
            window,
            cx,
            async move {
                let target =
                    tokio::task::spawn_blocking(move || directory.prepare_reset()).await??;
                if let Some(browser) = browser {
                    browser?.await?;
                }
                Ok(target)
            },
            |shell, result, window, cx| {
                let started = result.and_then(|target| {
                    shell
                        .profile
                        .update(cx, |profile, _| profile.begin_reset(target))
                });
                match started {
                    Ok(()) => shell.reset_session(window, cx),
                    Err(error) => {
                        let message = format!("Could not start clearing local app data. {error}");
                        shell.resetting = shell.profile.read(cx).reset_pending();
                        if shell.resetting {
                            shell.reset_error = Some(message);
                        } else {
                            if shell.cloud.is_none() {
                                shell.restore_account(window, cx);
                            }
                            shell.warning = Some(message);
                        }
                    }
                }
            },
        )
        .detach();
        cx.notify();
    }

    fn reset_session(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        desktop_settings::SettingsPane::set_skill_connections(None, vec![], cx);
        desktop_transcript::retire_transcripts(None, cx);
        desktop_chat::model_picker::Catalog::retire(None, cx);
        desktop_chat::reset_outboxes(cx);
        self.history = Default::default();
        self.metrics = None;
        self.connection_overlay = None;
        self.local_projects = None;
        self.warning = None;
        self.show_connections(window, cx);
        self.restoring_cloud = None;
        self.cloud = None;
        self.account = None;
        self.machines = Default::default();
        self.guide = Default::default();
        self.showing_account = false;
        #[cfg(feature = "voice")]
        self.calls.update(cx, |calls, cx| calls.reset(cx));
        for server in self.desks.drain(..) {
            server.desk.update(cx, |desk, _| desk.reset_local());
        }
        cx.set_global(desktop_projects::ProjectPreferences::default());
        appearance::set("system", cx);
        self.clear_local_data(window, cx);
        cx.notify();
    }

    fn clear_local_data(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let directory = self.profile.read(cx).directory.clone();
        let root = match directory.checked() {
            Ok(root) => root.to_owned(),
            Err(error) => {
                self.reset_error = Some(format!("Couldn’t clear local data. {error}"));
                cx.notify();
                return;
            }
        };
        let (credentials, preferences, moved, drafts) = self.profile.update(cx, |profile, _| {
            let credentials = profile.erase_credentials();
            let moved = profile.drafts.clear();
            profile.erase_preferences();
            (
                credentials,
                profile.flush(),
                moved,
                profile.drafts.cleared(),
            )
        });
        let previews = self.profile.read(cx).previews.clear();
        let models = desktop_chat::clear_retained_drafts(&root, cx);
        desktop_browser::BrowserPreview::reset_local(&root, cx);
        let browser = desktop_browser::BrowserProfile::reset_local(&root, cx);
        let bots = desktop_bots::BotSidebar::reset_local(&root, cx);
        let consent = desktop_settings::SettingsPane::reset_plugin_consent(cx);
        let notifications = self.notifications.reset_profile();
        let sounds = desktop_settings::SettingsPane::reset_notification_profile(cx);
        #[cfg(feature = "screen")]
        let screen = desktop_screen::reset_local(cx);
        let work = desktop_core::spawn(async move {
            let mut failures = Vec::new();
            if previews.await.is_err() {
                failures.push("saved chat previews");
            }
            if credentials.await.is_err() {
                failures.push("saved credentials");
            }
            if preferences.await.is_err() {
                failures.push("app preferences");
            }
            if drafts.await.is_err() {
                failures.push("chat drafts");
            }
            if !models.await {
                failures.push("model preferences");
            }
            #[cfg(feature = "screen")]
            if screen.await.is_err() {
                failures.push("screen sharing preferences");
            }
            if consent.await.is_err() {
                failures.push("plugin permissions");
            }
            if !notifications.await.unwrap_or(false) {
                failures.push("notifications");
            }
            if sounds.await.is_err() {
                failures.push("custom notification sounds");
            }
            if moved.is_err() {
                failures.push("draft attachments");
            }
            tokio::task::spawn_blocking(move || {
                if directory.checked().is_err() {
                    failures.push("the original profile folder");
                    return failures;
                }
                #[cfg(not(feature = "screen"))]
                if desktop_core::preferences::clear_screen_preferences(&root.join("screen-sharing"))
                    .is_err()
                {
                    failures.push("screen sharing preferences");
                }
                if crate::drafts::clear_backups(&root).is_err() {
                    failures.push("draft backups");
                }
                if desktop_inspector::InspectorProfile::reset_profile(&root).is_err() {
                    failures.push("editor drafts");
                }
                if desktop_account::clear_machine_trust(&root).is_err() {
                    failures.push("trusted machines");
                }
                failures
            })
            .await
        });
        cx.spawn_in(window, async move |weak, cx| {
            let mut failures = match work.await {
                Ok(Ok(failures)) => failures,
                _ => vec!["some local data"],
            };
            if bots.await.is_err() {
                failures.push("bot preferences");
            }
            if browser.await.is_err() {
                failures.push("browser data");
            }
            let _ = cx.update(|window, cx| {
                let _ = weak.update(cx, |shell, cx| shell.finish_reset(failures, window, cx));
            });
        })
        .detach();
    }

    fn finish_reset(
        &mut self,
        mut failures: Vec<&'static str>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if failures.is_empty()
            && self
                .profile
                .update(cx, |profile, _| profile.finish_reset())
                .is_err()
        {
            failures.push("the reset record");
        }
        if failures.is_empty() {
            self.resetting = false;
            if self.profile.read(cx).preferences.settings.menu_bar_mode && !super::tray::active(cx)
            {
                self.menu_bar_mode(true, window, cx);
            }
            self.welcome(window, cx);
        } else {
            self.reset_error = Some(format!(
                "Could not clear {}. Retry to finish resetting this profile.",
                failures.join(", ")
            ));
        }
        cx.notify();
    }
}
