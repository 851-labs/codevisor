use crate::{api::Host, session::Updates};
use anyhow::Result;
use rfb::{DesktopLayout, VncClient};
use tokio::sync::watch;

#[derive(Clone, Copy, Default)]
pub(super) struct Requested {
    size: Option<(u16, u16)>,
    scale: Option<u8>,
    manual: bool,
}

impl Requested {
    pub fn resize(&mut self, size: Option<(u16, u16)>, scale: Option<u8>) {
        self.size = size;
        self.scale = scale;
        self.manual = false;
    }

    pub fn set_scale(&mut self, scale: u8) {
        self.scale = Some(scale);
        self.manual = true;
    }

    fn allowed_scale(&self, resize_failed: bool) -> Option<u8> {
        self.scale
            .filter(|&scale| self.manual || !resize_failed || scale == 1)
    }
}

pub(super) fn supported(display: &str, layout: &DesktopLayout) -> bool {
    let [screen] = layout.screens.as_slice() else {
        return false;
    };
    display != "vnc:screen"
        && screen.x == 0
        && screen.y == 0
        && screen.width == layout.width
        && screen.height == layout.height
}

pub(super) async fn apply(
    mut changes: watch::Receiver<Requested>,
    vnc: &VncClient,
    host: &Host,
    display: &str,
    updates: &Updates,
) -> Result<()> {
    let mut previous = Requested::default();
    loop {
        changes.changed().await?;
        let next = *changes.borrow_and_update();
        if let Some((w, h)) = next.size
            && next.size != previous.size
            && updates.borrow().resizable
            && vnc
                .desktop_layout()
                .is_some_and(|layout| (layout.width, layout.height) != (w, h))
            && let Err(error) = vnc.resize_desktop(w, h).await
        {
            updates.send_modify(|s| {
                s.resizable = false;
                let reason = format!("Couldn’t resize the desktop. {error}");
                s.resize_issue = Some(reason.clone());
                s.notice = Some(reason);
            });
        }
        previous.size = next.size;
        if changes.has_changed()? {
            continue;
        }
        let scale = next.allowed_scale(updates.borrow().resize_issue.is_some());
        if let Some(scale) = scale
            && Some(scale) != previous.scale
        {
            match host.set_scale(display, scale).await {
                Ok(()) => {
                    previous.scale = Some(scale);
                    updates.send_modify(|s| s.scale = Some(scale));
                }
                Err(e) => updates.send_modify(|s| s.notice = Some(e.to_string())),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rfb::ScreenLayout;
    #[test]
    fn a_refused_resize_blocks_only_automatic_scale_increases() {
        let mut request = Requested::default();
        request.resize(Some((1920, 1080)), Some(2));
        assert_eq!(request.allowed_scale(false), Some(2));
        assert_eq!(request.allowed_scale(true), None);
        request.set_scale(2);
        assert_eq!(request.allowed_scale(true), Some(2));
        request.resize(Some((900, 600)), Some(1));
        assert_eq!(request.allowed_scale(true), Some(1));
    }

    #[test]
    fn resizing_requires_a_single_screen_covering_the_remote_framebuffer() {
        let screen = ScreenLayout {
            id: 7,
            x: 0,
            y: 0,
            width: 1024,
            height: 768,
            flags: 0,
        };
        let mut layout = DesktopLayout {
            width: 1024,
            height: 768,
            screens: vec![screen],
        };
        assert!(supported("vnc:desktop", &layout));
        assert!(supported("vnc:2", &layout));
        assert!(!supported("vnc:screen", &layout));
        layout.screens[0].x = 1;
        assert!(!supported("vnc:desktop", &layout));
        layout.screens.push(screen);
        assert!(!supported("vnc:desktop", &layout));
    }
}
