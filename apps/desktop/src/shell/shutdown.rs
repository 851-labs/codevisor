use super::{Shell, tray};
use crate::desk::menu::Quit;
use crate::profile::window::Placement;
use gpui::{App, Context, Window};
use std::time::Duration;

impl Shell {
    fn remember_window(&self, window: &Window, cx: &mut Context<Self>) {
        if self.resetting {
            return;
        }
        let previous = self.profile.read(cx).preferences.main_window;
        if let Some(current) = Placement::read(previous, window, cx)
            && previous != Some(current)
        {
            self.profile.update(cx, |profile, _| {
                profile.preferences.main_window = Some(current);
                profile.save();
            });
        }
    }

    pub(super) fn route_shutdown(&self, window: &mut Window, cx: &mut Context<Self>) {
        #[cfg(target_os = "macos")]
        let mut scale = window.scale_factor();
        cx.observe_window_bounds(window, move |shell, window, cx| {
            #[cfg(target_os = "macos")]
            if scale != window.scale_factor() {
                scale = window.scale_factor();
                window.on_next_frame(|window, _| {
                    window.set_traffic_light_position(crate::startup::traffic_light_position());
                });
            }
            if shell.resetting {
                return;
            }
            shell.save_bounds = Some(cx.spawn_in(window, async move |weak, cx| {
                cx.background_executor()
                    .timer(Duration::from_millis(300))
                    .await;
                let _ = cx.update(|window, cx| {
                    let _ = weak.update(cx, |shell, cx| shell.remember_window(window, cx));
                });
            }));
        })
        .detach();
        let main = window.window_handle();
        let owner = cx.weak_entity();
        App::on_action(cx, move |_: &Quit, cx| {
            let owner = owner.clone();
            cx.defer(move |cx| {
                let _ = main.update(cx, |_, window, cx| {
                    let _ = owner.update(cx, |shell, cx| shell.request_quit(window, cx));
                });
            });
        });
        #[cfg(target_os = "macos")]
        {
            use crate::desk::Command;
            let target = cx.weak_entity();
            App::on_action(cx, move |command: &Command, cx| {
                if cx.active_window().is_some()
                    || !matches!(
                        command,
                        Command::Settings | Command::ShowSettings(_) | Command::Account
                    )
                {
                    cx.propagate();
                    return;
                }
                let target = target.clone();
                let command = *command;
                cx.defer(move |cx| {
                    let _ = main.update(cx, |_, w, cx| {
                        let _ = target.update(cx, |shell, cx| shell.app_command(&command, w, cx));
                    });
                });
            });
        }
        let shell_handle = cx.weak_entity();
        window.on_window_should_close(cx, move |w, cx| {
            if tray::hide(w, cx) {
                return false;
            }
            shell_handle
                .update(cx, |shell, cx| shell.can_close(w, cx))
                .unwrap_or(true)
                && desktop_ui::prepare_close(w, cx)
        });

        #[cfg(feature = "voice")]
        let calls = self.calls.downgrade();
        cx.on_window_closed(move |cx, closed| {
            if closed != main.window_id() {
                return;
            }
            #[cfg(feature = "voice")]
            let _ = calls.update(cx, |calls, cx| calls.end(cx));
            cx.defer(|cx| {
                for handle in cx.windows() {
                    let _ = handle.update(cx, |_, window, cx| desktop_ui::close_window(window, cx));
                }
                cx.quit();
            });
        })
        .detach();
    }

    pub(super) fn close_main(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !tray::hide(window, cx) {
            self.request_quit(window, cx);
        }
    }

    pub(super) fn request_quit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.can_close(window, cx) {
            desktop_ui::close_window(window, cx);
        }
    }

    fn can_close(&mut self, w: &mut Window, cx: &mut Context<Self>) -> bool {
        if crate::confirm::active(cx) {
            return false;
        }
        self.remember_window(w, cx);
        let preferences = &self.profile.read(cx).preferences;
        if !crate::confirm::confirm_quit(
            cfg!(debug_assertions),
            !preferences.servers.is_empty() || !self.desks.is_empty(),
            preferences.settings.confirm_before_quitting,
        ) {
            return true;
        }
        #[cfg(not(target_os = "macos"))]
        tray::show(w, cx);
        crate::confirm::ask(
            crate::confirm::Question::Quit,
            w,
            cx,
            |shell, suppress, w, cx| {
                shell.remember_window(w, cx);
                if suppress {
                    shell.profile.update(cx, |profile, cx| {
                        profile.change_settings(cx, |settings| {
                            settings.confirm_before_quitting = false
                        });
                    });
                }
                desktop_ui::close_window(w, cx);
            },
        );
        false
    }
}
