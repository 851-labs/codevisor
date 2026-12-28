use super::{Frame, Root, variants::Surface};
use anyhow::{Result, ensure};
use desktop_settings::{SettingsPane, SettingsTab};
use gpui::{AppContext as _, px, size};
use std::time::Instant;

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Section {
    General,
    Shortcuts,
}

pub(super) fn valid_size(width: u16, height: u16) -> bool {
    width >= 780 && height >= 560
}

impl Frame {
    pub(super) fn validate_settings(&self) -> Result<()> {
        ensure!(
            self.port == 0 && self.pid == 0 && self.boot_id.is_empty(),
            "Settings frames do not use a server."
        );
        ensure!(
            valid_size(self.width, self.height) && self.variants.iter().all(|v| v.fits_settings()),
            "Settings needs at least 780x560 points."
        );
        ensure!(
            !self.sidebar
                && !self.sidebar_drawer
                && self.inspector_tab().is_none()
                && self.tab.is_none()
                && self.file.is_none()
                && !self.changes_layout()
                && !self.preview
                && !self.bots
                && self.thread.is_none()
                && self.archive.is_none()
                && !self.wants_picker()
                && !self.opens_desk_overlay()
                && self.project.is_none()
                && !self.has_draft()
                && self.launch.is_none()
                && !self.lightbox
                && !self.opening
                && self.worked.is_none()
                && !self.tools
                && self.tool_result.is_none()
                && self.above_bottom == 0,
            "Settings is a separate window."
        );
        self.validate_displays()
    }

    pub(super) fn render_settings(&self, start: Instant) -> Result<()> {
        let mut app = self.headless();
        app.update(|cx| self.set_appearance(cx));
        let bounds = size(px(f32::from(self.width)), px(f32::from(self.height)));
        let window = app.open_window(bounds, |w, cx| {
            let pane = cx.new(|cx| {
                let mut pane = SettingsPane::disconnected(w, cx);
                if matches!(self.section, Some(Section::Shortcuts)) {
                    pane.show(SettingsTab::Shortcuts, cx);
                }
                pane
            });
            cx.new(|cx| Root::new(pane, w, cx))
        })?;
        self.prepare_window(&mut app, window)?;
        self.timing("initialize", start);
        let outputs = self.capture(&mut app, window, Surface::Settings)?;
        let save = Instant::now();
        for image in outputs {
            image.publish(|| Ok(()))?;
        }
        self.timing("publish", save);
        self.timing("total", start);
        Ok(())
    }
}
