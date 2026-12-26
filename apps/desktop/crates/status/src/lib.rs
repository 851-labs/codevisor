mod icon;
mod menu;
#[cfg(any(target_os = "linux", test))]
mod notifier;
#[cfg(any(windows, test))]
mod taskbar;

#[cfg(target_os = "linux")]
#[path = "linux/mod.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "macos/mod.rs"]
mod platform;
#[cfg(windows)]
#[path = "windows/mod.rs"]
mod platform;

use anyhow::{Result, ensure};
use async_channel::Receiver;
use gpui::{AsyncApp, Global, Window};
use menu::Actions;
pub use menu::MenuBarAction;
#[cfg(target_os = "macos")]
pub use platform::{MainWindow, QuitConfirmation, confirm_quit};
#[cfg(target_os = "linux")]
pub use platform::{restore_after_map, window_bounds};

#[must_use]
pub struct MenuBarMode {
    tray: platform::Tray,
    actions: Actions,
}

impl Global for MenuBarMode {}

impl MenuBarMode {
    pub async fn enable(cx: &AsyncApp) -> Result<(Self, Receiver<MenuBarAction>)> {
        let (actions, receiver) = Actions::channel();
        let tray = platform::Tray::install(cx, actions.clone()).await?;
        Ok((Self { tray, actions }, receiver))
    }

    pub fn is_available(&self) -> bool {
        !self.actions.is_closed()
    }

    pub fn hide_window(&self, window: &Window) -> Result<()> {
        ensure!(self.is_available(), "The Codevisor tray is unavailable");
        self.tray.hide(window)
    }

    pub fn show_window(&self, window: &Window) -> Result<()> {
        self.tray.show(window)
    }
}

impl Drop for MenuBarMode {
    fn drop(&mut self) {
        self.actions.close();
    }
}
