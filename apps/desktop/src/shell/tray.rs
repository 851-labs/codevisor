use super::Shell;
use desktop_status::{MenuBarAction, MenuBarMode};
use gpui::{AnyWindowHandle, App, Context, Global, Window, prelude::*};

struct Main(AnyWindowHandle);
impl Global for Main {}

pub(crate) fn active(cx: &App) -> bool {
    cx.try_global::<MenuBarMode>()
        .is_some_and(MenuBarMode::is_available)
}

pub(crate) fn hide(window: &Window, cx: &App) -> bool {
    if crate::confirm::active(cx) {
        return false;
    }
    if let Some(mode) = cx.try_global::<MenuBarMode>() {
        return mode.hide_window(window).is_ok();
    }
    #[cfg(target_os = "macos")]
    if let Some(main) = cx.try_global::<desktop_status::MainWindow>() {
        return main.hide(window).is_ok();
    }
    false
}

pub(crate) fn show(window: &Window, cx: &App) {
    if cx
        .try_global::<MenuBarMode>()
        .is_some_and(|mode| mode.show_window(window).is_ok())
    {
        return;
    }
    #[cfg(target_os = "macos")]
    if cx
        .try_global::<desktop_status::MainWindow>()
        .is_some_and(|main| main.show(window).is_ok())
    {
        return;
    }
    window.activate_window();
}

pub(super) fn register(window: &Window, cx: &mut App) {
    #[cfg(target_os = "macos")]
    if let Ok(main) = desktop_status::MainWindow::new(window, cx) {
        cx.set_global(main);
    }
    cx.set_global(Main(window.window_handle()));
}

pub(crate) fn reopen(cx: &mut App) {
    if let Some(Main(handle)) = cx.try_global::<Main>() {
        let handle = *handle;
        let _ = handle.update(cx, |_, window, cx| show(window, cx));
    }
}

impl Shell {
    pub(super) fn menu_bar_mode(
        &mut self,
        enable: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !enable {
            self.tray = None;
            self.disable_tray(window, cx);
            return;
        }
        if active(cx) {
            return;
        }
        let handle = window.window_handle();
        self.tray = Some(cx.spawn(async move |weak, cx| {
            let result = MenuBarMode::enable(cx).await;
            let Ok((mode, events)) = result else {
                let _ = handle.update(cx, |_, window, cx| {
                    let _ = weak.update(cx, |shell, cx| shell.tray_failure(window, cx));
                });
                return;
            };
            let installed = handle.update(cx, |_, window, cx| {
                weak.update(cx, |shell, cx| {
                    cx.set_global(mode);
                    if !hide(window, cx) {
                        shell.tray_failure(window, cx);
                        return false;
                    }
                    shell.store_mode(true, cx);
                    true
                })
            });
            if !matches!(installed, Ok(Ok(true))) {
                return;
            }
            while let Ok(event) = events.recv().await {
                let delivered = handle.update(cx, |_, window, cx| {
                    weak.update(cx, |shell, cx| shell.tray_action(event, window, cx))
                });
                if !matches!(delivered, Ok(Ok(()))) {
                    return;
                }
            }
            let _ = handle.update(cx, |_, window, cx| {
                let _ = weak.update(cx, |shell, cx| shell.tray_failure(window, cx));
            });
        }));
    }

    fn store_mode(&self, enabled: bool, cx: &mut Context<Self>) {
        self.profile.update(cx, |profile, _| {
            if profile.preferences.settings.menu_bar_mode != enabled {
                profile.preferences.settings.menu_bar_mode = enabled;
                profile.save();
            }
        });
        if let Some(scene) = self.settings()
            && let Some(view) = scene.read(cx).view().cloned()
        {
            let preferences = self.profile.read(cx).preferences.settings.clone();
            view.update(cx, |v, cx| v.set_preferences(preferences, cx));
        }
        cx.notify();
    }

    fn disable_tray(&self, window: &Window, cx: &mut Context<Self>) {
        show(window, cx);
        if cx.has_global::<MenuBarMode>() {
            drop(cx.remove_global::<MenuBarMode>());
        }
        #[cfg(target_os = "macos")]
        cx.set_activation_policy(gpui::ActivationPolicy::Regular);
        cx.activate(true);
        self.store_mode(false, cx);
    }

    fn tray_failure(&mut self, window: &Window, cx: &mut Context<Self>) {
        self.disable_tray(window, cx);
        self.warning = Some(
            if cfg!(target_os = "macos") {
                "The menu bar is unavailable. Codevisor will stay open as a regular app."
            } else {
                "The system tray is unavailable. Codevisor will stay open as a regular app."
            }
            .into(),
        );
        cx.notify();
    }

    fn tray_action(&mut self, event: MenuBarAction, window: &mut Window, cx: &mut Context<Self>) {
        match event {
            MenuBarAction::Open => show(window, cx),
            MenuBarAction::Settings => {
                self.open_settings(crate::desk::settings::Request::Open, window, cx)
            }
            MenuBarAction::Quit => {
                show(window, cx);
                self.request_quit(window, cx);
            }
        }
    }
}
