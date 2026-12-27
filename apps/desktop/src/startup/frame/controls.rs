use super::{Desk, Frame};
use anyhow::{Result, ensure};

impl Frame {
    pub(crate) fn uses_snapshot(&self) -> bool {
        self.bots || self.archive.is_some()
    }

    pub(crate) fn wants_overlay(&self) -> bool {
        self.projects || self.opens_desk_overlay()
    }

    pub(super) fn opens_desk_overlay(&self) -> bool {
        self.palette || self.rename
    }

    pub(crate) fn wants_picker(&self) -> bool {
        self.models || self.projects
    }

    pub(super) fn validate_controls(&self) -> Result<()> {
        if self.projects {
            ensure!(
                !self.models && self.attachment.is_none(),
                "--projects cannot be combined with --models or --attachment."
            );
        }
        if self.archive.is_some() {
            ensure!(
                self.tab.is_none()
                    && self.file.is_none()
                    && self.launch.is_none()
                    && !self.bots
                    && !self.wants_overlay()
                    && self.plain_view(),
                "--tab archive:<pane UUID> requires one archived tab without other controls."
            );
        }
        if self.rename {
            let one_tab = self.tab.is_some() != self.file.is_some();
            ensure!(
                one_tab
                    && !self.bots
                    && !self.palette
                    && self.launch.is_none()
                    && self.plain_view(),
                "--rename requires one plain local chat or file tab."
            );
        }
        if self.palette {
            ensure!(
                self.plain_view(),
                "--palette requires a plain chat, file, New Chat or Bots frame."
            );
        }
        self.validate_bots()?;
        self.validate_panels()
    }

    fn plain_view(&self) -> bool {
        !self.code_controls()
            && self.thread.is_none()
            && !self.has_draft()
            && !self.info
            && !self.sidebar_drawer
    }

    fn code_controls(&self) -> bool {
        self.worked.is_some()
            || self.above_bottom != 0
            || self.tools
            || self.wants_picker()
            || self.opening
            || self.lightbox
            || self.preview
            || self.inspector
    }

    fn validate_bots(&self) -> Result<()> {
        ensure!(
            self.thread.is_none() || self.bots,
            "--thread requires --worktree --bots."
        );
        if self.bots {
            ensure!(
                self.thread.is_none() || !self.has_draft(),
                "--thread cannot be used with --draft-stdin or --attachment."
            );
            let code_target = self.tab.is_some() || self.file.is_some() || self.launch.is_some();
            ensure!(
                !code_target && !self.code_controls(),
                "Bots cannot be combined with Code frame controls."
            );
        }
        Ok(())
    }

    fn validate_panels(&self) -> Result<()> {
        if self.info {
            ensure!(!self.inspector, "--info cannot be used with --inspector.");
            ensure!(
                self.bots || self.tab.is_some() || self.file.is_some(),
                "--info requires a tab or Bots."
            );
        }
        if self.sidebar_drawer {
            ensure!(
                self.width < Desk::SIDEBAR_DOCK_WIDTH,
                "The sidebar drawer needs a width below {} points.",
                Desk::SIDEBAR_DOCK_WIDTH
            );
            ensure!(
                self.sidebar && self.inspector_tab().is_none(),
                "The sidebar drawer requires the sidebar enabled and the inspector closed."
            );
            ensure!(
                !self.wants_picker() && !self.lightbox,
                "The sidebar drawer cannot open with a New Chat picker or lightbox."
            );
        }
        Ok(())
    }
}
