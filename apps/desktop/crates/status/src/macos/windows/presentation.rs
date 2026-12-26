use super::{Step, identity};
use gpui::{ActivationPolicy, App};
use objc2::ClassType;
use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSPanel, NSWindow, NSWindowStyleMask,
};
use objc2_foundation::NSObjectProtocol;

pub(super) fn sync(app: &NSApplication, closing: Option<usize>, cx: &mut App) {
    let windows = app.windows();
    let policy = dock_policy(
        windows.iter().map(|window| WindowState::read(&window)),
        closing,
    );
    set_policy(app, policy, cx);
}

#[derive(Clone, Copy)]
pub(super) struct WindowState {
    pub(super) id: usize,
    style: NSWindowStyleMask,
    panel: bool,
    visible: bool,
    minimized: bool,
}

impl WindowState {
    pub(super) fn read(window: &NSWindow) -> Self {
        Self {
            id: identity(window),
            style: window.styleMask(),
            panel: window.isKindOfClass(NSPanel::class()),
            visible: window.isVisible(),
            minimized: window.isMiniaturized(),
        }
    }

    fn app_window(self) -> bool {
        self.style.contains(NSWindowStyleMask::Titled) && !self.panel
    }

    pub(super) fn can_host_quit(self) -> bool {
        self.app_window() && self.visible && !self.minimized
    }

    pub(super) fn hide_step(self, simple_fullscreen: bool) -> Step {
        if self.style.contains(NSWindowStyleMask::FullScreen) {
            Step::ExitFullScreen
        } else if simple_fullscreen {
            Step::ExitSimpleFullScreen
        } else if self.minimized {
            Step::Deminiaturize
        } else if self.visible {
            Step::OrderOut
        } else {
            Step::Wait
        }
    }
}

fn dock_policy(
    windows: impl IntoIterator<Item = WindowState>,
    closing: Option<usize>,
) -> NSApplicationActivationPolicy {
    let has_app_window = windows.into_iter().any(|window| {
        Some(window.id) != closing && window.app_window() && (window.visible || window.minimized)
    });
    if has_app_window {
        NSApplicationActivationPolicy::Regular
    } else {
        NSApplicationActivationPolicy::Accessory
    }
}

pub(super) fn set_policy(app: &NSApplication, policy: NSApplicationActivationPolicy, cx: &mut App) {
    if app.activationPolicy() == policy {
        return;
    }
    if policy == NSApplicationActivationPolicy::Regular {
        cx.set_activation_policy(ActivationPolicy::Regular);
    } else if policy == NSApplicationActivationPolicy::Accessory {
        cx.set_activation_policy(ActivationPolicy::Accessory);
    } else {
        app.setActivationPolicy(policy);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WINDOW: WindowState = WindowState {
        id: 1,
        style: NSWindowStyleMask::Titled,
        panel: false,
        visible: true,
        minimized: false,
    };

    #[test]
    fn the_dock_tracks_presented_app_windows_even_when_minimized() {
        let minimized = WindowState {
            id: 2,
            visible: false,
            minimized: true,
            ..WINDOW
        };
        let panel = WindowState {
            id: 3,
            panel: true,
            ..WINDOW
        };
        let untitled = WindowState {
            id: 4,
            style: NSWindowStyleMask::Borderless,
            ..WINDOW
        };
        let hidden = WindowState {
            id: 5,
            visible: false,
            ..WINDOW
        };
        let regular = NSApplicationActivationPolicy::Regular;
        let accessory = NSApplicationActivationPolicy::Accessory;

        assert!(WINDOW.can_host_quit());
        assert!(
            ![minimized, panel, untitled, hidden]
                .iter()
                .any(|state| state.can_host_quit())
        );
        assert_eq!(dock_policy([], None), accessory);
        assert_eq!(dock_policy([WINDOW], None), regular);
        assert_eq!(dock_policy([WINDOW, minimized], Some(1)), regular);
        assert_eq!(dock_policy([minimized], Some(2)), accessory);
        assert_eq!(
            dock_policy([panel, untitled, hidden, WINDOW], Some(1)),
            accessory
        );
    }

    #[test]
    fn hide_waits_for_restoration_before_ordering_a_window_out() {
        let hidden = WindowState {
            visible: false,
            ..WINDOW
        };
        let minimized = WindowState {
            minimized: true,
            ..hidden
        };
        let fullscreen = WindowState {
            style: WINDOW.style | NSWindowStyleMask::FullScreen,
            ..WINDOW
        };
        assert_eq!(hidden.hide_step(false), Step::Wait);
        assert_eq!(minimized.hide_step(false), Step::Deminiaturize);
        assert_eq!(fullscreen.hide_step(false), Step::ExitFullScreen);
        assert_eq!(WINDOW.hide_step(true), Step::ExitSimpleFullScreen);
        assert_eq!(WINDOW.hide_step(false), Step::OrderOut);
    }
}
