use super::{Desk, Frame};
use anyhow::{Context as _, Result, ensure};
use desktop_projects::ProjectDirectory;
use desktop_transcript::FrameToolResult;
use same_file::Handle;
use serde::{Deserialize, Deserializer};
use std::path::Path;

pub(super) fn input_text<'de, D: Deserializer<'de>>(input: D) -> Result<Option<String>, D::Error> {
    String::deserialize(input).map(Some)
}

const MAX_FIND_BYTES: usize = 512;
const MAX_PALETTE_QUERY_BYTES: usize = 256;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum FileLayout {
    Split(uuid::Uuid),
    Float(uuid::Uuid),
}

impl FileLayout {
    pub(crate) fn pane(self) -> uuid::Uuid {
        match self {
            Self::Split(pane) | Self::Float(pane) => pane,
        }
    }
}

pub(super) fn target_uuid<'de, D: Deserializer<'de>>(
    input: D,
) -> Result<Option<uuid::Uuid>, D::Error> {
    let value = String::deserialize(input)?;
    let id = uuid::Uuid::try_parse(&value).map_err(serde::de::Error::custom)?;
    if !value.eq_ignore_ascii_case(&id.to_string()) {
        return Err(serde::de::Error::custom("Expected a hyphenated UUID."));
    }
    Ok(Some(id))
}

pub(super) fn tool_result<'de, D: Deserializer<'de>>(
    input: D,
) -> Result<Option<FrameToolResult>, D::Error> {
    FrameToolResult::new(u8::deserialize(input)?)
        .map(Some)
        .map_err(serde::de::Error::custom)
}

pub(super) struct ProjectFolder {
    directory: ProjectDirectory,
    handle: Handle,
}

impl ProjectFolder {
    pub(super) fn open(directory: &ProjectDirectory) -> Result<Self> {
        Ok(Self {
            handle: Self::checked(directory)?,
            directory: directory.clone(),
        })
    }

    pub(super) fn verify(&self) -> Result<()> {
        ensure!(
            Self::checked(&self.directory)? == self.handle,
            "The registered project folder was replaced."
        );
        Ok(())
    }

    fn checked(directory: &ProjectDirectory) -> Result<Handle> {
        let path = Path::new(&directory.path);
        ensure!(
            path.is_absolute()
                && path.parent().is_some()
                && path.is_dir()
                && path.canonicalize()?.as_os_str() == path.as_os_str(),
            "Expected an existing, canonical local project folder."
        );
        let git = path.ancestors().any(|parent| {
            parent
                .join(".git")
                .symlink_metadata()
                .is_ok_and(|meta| meta.is_dir() || meta.is_file())
        });
        ensure!(git == directory.is_git, "The project's Git status changed.");
        Handle::from_path(path).context("Could not open the registered project folder.")
    }
}

impl Frame {
    pub(crate) fn verify_frame_folder(&self, directory: &ProjectDirectory) -> Result<()> {
        self.project_folder
            .as_ref()
            .filter(|folder| folder.directory == *directory)
            .context("The selected project folder changed.")?
            .verify()
    }

    pub(crate) fn uses_snapshot(&self) -> bool {
        self.bots || self.archive.is_some() || self.changes_layout()
    }

    pub(super) fn changes_layout(&self) -> bool {
        self.open_image.is_some() || self.file_layout().is_some() || self.tab_layout().is_some()
    }

    pub(crate) fn file_layout(&self) -> Option<FileLayout> {
        self.split_with
            .map(FileLayout::Split)
            .or_else(|| self.float_with.map(FileLayout::Float))
    }

    pub(crate) fn sidebar_visible(&self) -> bool {
        self.sidebar && (self.width >= Desk::SIDEBAR_DOCK_WIDTH || self.sidebar_drawer)
    }

    pub(crate) fn has_draft(&self) -> bool {
        self.draft.is_some() || self.attachment.is_some()
    }

    pub(crate) fn wants_overlay(&self) -> bool {
        self.parameters || self.projects || self.locations || self.opens_desk_overlay()
    }

    pub(super) fn opens_desk_overlay(&self) -> bool {
        self.new_project || self.palette || self.rename || self.wants_find() || self.go_to_line
    }

    pub(crate) fn wants_find(&self) -> bool {
        self.find.is_some()
    }

    pub(crate) fn wants_picker(&self) -> bool {
        self.models || self.parameters || self.projects || self.locations
    }

    pub(super) fn validate_reading(&self) -> Result<()> {
        ensure!(
            self.tab.is_some() || (self.worked.is_none() && self.above_bottom == 0),
            "The reading controls need a chat."
        );
        ensure!(
            self.worked.is_some() || !self.tools,
            "Choose a Worked section first."
        );
        ensure!(
            self.tool_result.is_none() || self.tools,
            "--tool-result requires --worked and --tools."
        );
        ensure!(self.above_bottom <= 4096, "Invalid scroll distance.");
        Ok(())
    }

    pub(super) fn validate_controls(&self) -> Result<()> {
        ensure!(
            self.new_project || !self.clone_repository,
            "Clone needs Add Project."
        );
        if self.new_project {
            ensure!(
                self.plain_view()
                    && !self.changes_layout()
                    && !self.palette
                    && !self.rename
                    && !self.go_to_line
                    && !self.wants_find()
                    && !self.bots
                    && self.project.is_none()
                    && self.launch.is_none()
                    && self.archive.is_none()
                    && self.file.is_none()
                    && self.tab.is_none(),
                "--new-project requires a plain worktree New Chat frame."
            );
        }
        if self.changes_layout() {
            self.validate_layout()?;
        }
        if let Some(query) = &self.find {
            self.validate_find(query)?;
        }
        if self.go_to_line {
            ensure!(
                self.file.is_some()
                    && self.tab.is_none()
                    && self.plain_view()
                    && self.find.is_none()
                    && !self.palette
                    && !self.rename
                    && !self.bots
                    && self.project.is_none()
                    && self.launch.is_none()
                    && self.archive.is_none(),
                "--go-to-line requires one plain local file tab."
            );
        }
        self.validate_new_chat()?;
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

    fn validate_layout(&self) -> Result<()> {
        let mode = match (
            self.split_with,
            self.float_with,
            self.new_tab,
            self.side_chat,
            &self.open_image,
        ) {
            (Some(_), None, None, None, None) => "--split-with",
            (None, Some(_), None, None, None) => "--float-with",
            (None, None, Some(_), None, None) => "--new-tab",
            (None, None, None, Some(_), None) => "--side-chat",
            (None, None, None, None, Some(_)) => "--open-image",
            _ => anyhow::bail!(
                "Choose only one of --split-with, --float-with, --new-tab, --side-chat or --open-image."
            ),
        };
        let primary = self
            .tab
            .xor(self.file)
            .with_context(|| format!("{mode} requires one chat or file tab."))?;
        ensure!(
            Some(primary) != self.file_layout().map(FileLayout::pane),
            "Choose distinct IDs for --tab and {mode}."
        );
        ensure!(
            self.plain_content()
                && !self.opens_desk_overlay()
                && !self.bots
                && self.archive.is_none()
                && self.project.is_none()
                && self.launch.is_none(),
            "{mode} requires a plain local chat or source file without overlays."
        );
        Ok(())
    }

    pub(super) fn validate_palette_query(&self) -> Result<()> {
        let Some(query) = &self.palette_query else {
            return Ok(());
        };
        ensure!(
            self.palette && !self.settings,
            "--palette-query requires --worktree --palette."
        );
        validate_query(query, "--palette-query", MAX_PALETTE_QUERY_BYTES)
    }

    fn validate_find(&self, query: &str) -> Result<()> {
        let one_tab = self.tab.is_some() != self.file.is_some();
        ensure!(
            one_tab
                && self.plain_view()
                && !self.bots
                && self.archive.is_none()
                && !self.palette
                && !self.rename
                && self.project.is_none()
                && self.launch.is_none(),
            "--find-stdin requires one plain local chat or file tab."
        );
        validate_query(query, "--find-stdin", MAX_FIND_BYTES)
    }

    fn validate_new_chat(&self) -> Result<()> {
        if self.parameters {
            ensure!(
                self.launch.is_some(),
                "--parameters requires --harness and --model."
            );
            ensure!(
                !self.models && !self.projects && !self.locations,
                "--parameters cannot be combined with --models, --projects or --locations."
            );
        }
        if self.locations {
            ensure!(self.project.is_some(), "--locations requires --project.");
            ensure!(
                !self.models && !self.projects,
                "--locations cannot be combined with --models or --projects."
            );
        }
        if self.parameters || self.project.is_some() {
            let flag = if self.parameters {
                "--parameters"
            } else {
                "--project"
            };
            ensure!(
                self.tab.is_none()
                    && self.file.is_none()
                    && self.archive.is_none()
                    && !self.bots
                    && self.thread.is_none()
                    && !self.opens_desk_overlay()
                    && !self.other_code_controls()
                    && self.attachment.is_none()
                    && !self.sidebar_drawer
                    && !self.info,
                "{flag} requires New Chat without other views or overlays."
            );
        }
        Ok(())
    }

    fn plain_view(&self) -> bool {
        self.plain_content() && !self.inspector
    }

    fn plain_content(&self) -> bool {
        !self.wants_picker()
            && !self.content_controls()
            && self.thread.is_none()
            && !self.has_draft()
            && !self.info
            && !self.sidebar_drawer
    }

    fn code_controls(&self) -> bool {
        self.wants_picker() || self.other_code_controls()
    }

    fn other_code_controls(&self) -> bool {
        self.inspector || self.content_controls()
    }

    fn content_controls(&self) -> bool {
        self.worked.is_some()
            || self.above_bottom != 0
            || self.tools
            || self.tool_result.is_some()
            || self.opening
            || self.lightbox
            || self.preview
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

fn validate_query(query: &str, flag: &str, max_bytes: usize) -> Result<()> {
    let nonblank = query.chars().any(|c| !c.is_whitespace() && c != '\u{feff}');
    let single_line = !query
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'));
    ensure!(
        query.len() <= max_bytes && nonblank && single_line,
        "{flag} needs 1 to {max_bytes} bytes of nonblank single-line UTF-8 text without controls."
    );
    Ok(())
}
