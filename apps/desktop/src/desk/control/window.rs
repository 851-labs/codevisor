use super::Desk;
use crate::desk::panels::Side;
use desktop_control::{WindowContext, WindowRequest};
use gpui::{App, Context, Subscription, Window};
use std::{cell::Cell, rc::Rc};

#[cfg(target_os = "macos")]
mod macos;

pub(super) struct Control {
    actions: Actions,
    minimized: Rc<Cell<bool>>,
    _visibility: Subscription,
}

struct Actions(&'static [&'static str]);

const UNAVAILABLE: &str = "Window action is unavailable on this platform";

impl Actions {
    fn for_platform(os: &str, compositor: &str) -> Self {
        Self(match (os, compositor) {
            ("macos", _) => &[
                "focus",
                "minimize",
                "restore",
                "frame",
                "fullscreen",
                "sidebar",
            ],
            ("linux", "X11") => &["focus", "minimize", "fullscreen", "sidebar"],
            ("linux", "Wayland") => &["focus", "fullscreen", "sidebar"],
            ("windows", _) => &["minimize", "fullscreen", "sidebar"],
            _ => &["sidebar"],
        })
    }

    fn require(&self, request: WindowRequest) -> Result<(), &'static str> {
        let name = match request {
            WindowRequest::Focus => "focus",
            WindowRequest::Minimize => "minimize",
            WindowRequest::Restore => "restore",
            WindowRequest::Frame { .. } => "frame",
            WindowRequest::Fullscreen { .. } => "fullscreen",
            WindowRequest::Sidebar { .. } => "sidebar",
        };
        if self.0.contains(&name) {
            Ok(())
        } else {
            Err(UNAVAILABLE)
        }
    }
}

impl Control {
    pub(super) fn new(window: &Window, cx: &App) -> Self {
        let minimized = Rc::new(Cell::new(false));
        let observed = minimized.clone();
        let visibility = window.observe_window_visibility(move |visibility, _, _| {
            if visibility.is_visible() {
                observed.set(false);
            }
        });
        Self {
            actions: Actions::for_platform(std::env::consts::OS, cx.compositor_name()),
            minimized,
            _visibility: visibility,
        }
    }

    pub(super) fn actions(&self) -> Vec<String> {
        self.actions.0.iter().copied().map(String::from).collect()
    }

    pub(super) fn context(&self, window: &Window, sidebar_visible: bool) -> Option<WindowContext> {
        #[cfg(target_os = "macos")]
        if let Some(context) = macos::context(window, sidebar_visible) {
            return Some(context);
        }
        let is_minimized = !window.is_visible();
        if is_minimized && !self.minimized.get() {
            return None;
        }
        let bounds = if is_minimized {
            window.window_bounds().get_bounds()
        } else {
            window.bounds()
        };
        Some(WindowContext {
            x: f32::from(bounds.origin.x).into(),
            y: f32::from(bounds.origin.y).into(),
            width: f32::from(bounds.size.width).into(),
            height: f32::from(bounds.size.height).into(),
            is_fullscreen: window.is_fullscreen(),
            is_minimized,
            sidebar_visible,
        })
    }

    pub(super) fn perform(
        &self,
        request: WindowRequest,
        desk: &mut Desk,
        window: &mut Window,
        cx: &mut Context<Desk>,
    ) -> Result<(), &'static str> {
        self.actions.require(request)?;
        match request {
            WindowRequest::Sidebar { visible } => {
                desk.panel_visibility(Side::Sidebar, visible, window, cx);
            }
            WindowRequest::Focus if crate::shell::tray::active(cx) => {
                crate::shell::tray::show(window, cx);
            }
            WindowRequest::Focus => {
                #[cfg(target_os = "macos")]
                {
                    cx.activate(true);
                    macos::restore(window)?;
                }
                window.activate_window();
            }
            WindowRequest::Minimize => {
                if window.is_fullscreen() {
                    return Err("Exit fullscreen before minimizing");
                }
                let current = self
                    .context(window, false)
                    .ok_or("Show the window before minimizing")?;
                if !current.is_minimized {
                    window.minimize_window();
                }
            }
            WindowRequest::Fullscreen { enabled } => {
                if enabled != window.is_fullscreen() {
                    #[cfg(not(target_os = "macos"))]
                    if !window.is_visible() {
                        return Err("Show the window before changing fullscreen");
                    }
                    window.toggle_fullscreen();
                }
            }
            #[cfg(target_os = "macos")]
            WindowRequest::Frame {
                x,
                y,
                width,
                height,
            } => {
                if window.is_fullscreen() {
                    return Err("Exit fullscreen before changing the window frame");
                }
                macos::set_frame(
                    window,
                    Frame {
                        x,
                        y,
                        width,
                        height,
                    },
                )?;
            }
            #[cfg(target_os = "macos")]
            WindowRequest::Restore => macos::restore(window)?,
            #[cfg(not(target_os = "macos"))]
            WindowRequest::Frame { .. } | WindowRequest::Restore => return Err(UNAVAILABLE),
        }
        Ok(())
    }

    pub(super) fn complete(&self, request: WindowRequest, window: &Window) -> bool {
        let restored = || {
            self.context(window, false)
                .is_some_and(|context| !context.is_minimized)
        };
        match request {
            WindowRequest::Focus => window.is_window_active() && restored(),
            WindowRequest::Minimize => {
                #[cfg(target_os = "macos")]
                if let Some(context) = macos::context(window, false) {
                    return context.is_minimized;
                }
                if window.is_visible() || window.is_window_active() {
                    return false;
                }
                self.minimized.set(true);
                true
            }
            WindowRequest::Restore => restored(),
            WindowRequest::Fullscreen { enabled } => enabled == window.is_fullscreen(),
            WindowRequest::Frame { .. } | WindowRequest::Sidebar { .. } => true,
        }
    }
}

#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Copy, Debug, PartialEq)]
struct Frame {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[cfg(any(target_os = "macos", test))]
impl Frame {
    fn validate(
        mut self,
        minimum: (f64, f64),
        displays: impl Iterator<Item = Frame>,
    ) -> Result<Self, &'static str> {
        if ![self.x, self.y, self.width, self.height]
            .into_iter()
            .all(f64::is_finite)
            || self.width <= 0.
            || self.height <= 0.
        {
            return Err("A finite frame with positive dimensions is required");
        }
        self.width = self.width.max(minimum.0);
        self.height = self.height.max(minimum.1);
        for display in displays {
            if self.x >= display.x
                && self.y >= display.y
                && self.x + self.width <= display.x + display.width
                && self.y + self.height <= display.y + display.height
            {
                return Ok(self);
            }
        }
        Err("Window frame must fit within a screen's visible bounds")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsupported_window_commands_are_refused_before_activation_or_resize() {
        let x11 = Actions::for_platform("linux", "X11");
        let wayland = Actions::for_platform("linux", "Wayland");
        let windows = Actions::for_platform("windows", "");
        let mac = Actions::for_platform("macos", "");
        let frame = WindowRequest::Frame {
            x: 0.,
            y: 0.,
            width: 900.,
            height: 600.,
        };
        for action in [frame, WindowRequest::Restore] {
            for platform in [&x11, &wayland, &windows] {
                assert_eq!(platform.require(action), Err(UNAVAILABLE));
            }
            assert_eq!(mac.require(action), Ok(()));
        }
        assert_eq!(windows.require(WindowRequest::Focus), Err(UNAVAILABLE));
        assert_eq!(wayland.require(WindowRequest::Minimize), Err(UNAVAILABLE));
        assert_eq!(x11.require(WindowRequest::Minimize), Ok(()));
        assert_eq!(windows.require(WindowRequest::Minimize), Ok(()));
    }

    #[test]
    fn frame_validation_respects_minimum_size_the_dock_and_the_secondary_display() {
        let left = Frame {
            x: -1200.,
            y: 0.,
            width: 1200.,
            height: 880.,
        };
        let right = Frame {
            x: 0.,
            y: 70.,
            width: 1920.,
            height: 970.,
        };
        let frame = Frame {
            x: -480.,
            y: 250.,
            width: 50.,
            height: 50.,
        };
        let check = |candidate: Frame| candidate.validate((480., 600.), [left, right].into_iter());
        assert_eq!(
            check(frame),
            Ok(Frame {
                width: 480.,
                height: 600.,
                ..frame
            })
        );
        assert!(check(Frame { x: -479., ..frame }).is_err());
        assert!(
            check(Frame {
                x: 0.,
                y: 69.,
                ..frame
            })
            .is_err()
        );
        assert!(
            check(Frame {
                x: 0.,
                y: 70.,
                ..frame
            })
            .is_ok()
        );
        for width in [0., -1., f64::NAN, f64::INFINITY, f64::MAX] {
            assert!(check(Frame { width, ..frame }).is_err());
        }
    }
}
