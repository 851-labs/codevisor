use super::Existing;
use desktop_projects::{PickerTarget, ProjectDirectory, ProjectEvent, Selection};

#[derive(Clone, PartialEq, Eq)]
pub(super) enum Target {
    Pane(Existing),
    Scratch,
    Missing(desktop_projects::MissingCheckout),
    Pending(Selection),
    Project(Selection, ProjectDirectory),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Control {
    Project,
    Location,
}

pub(super) struct PickerUpdate {
    pub target: Option<Target>,
    pub dismiss: bool,
}

impl Target {
    pub fn selected(selection: Option<Selection>) -> Self {
        selection.map_or(Self::Scratch, Self::Pending)
    }

    pub fn activated(&self, mut project: Selection, directory: Option<ProjectDirectory>) -> Self {
        if let Some(current) = self.selection()
            && current.id.eq_ignore_ascii_case(&project.id)
        {
            project.new_worktree = current.new_worktree;
            if directory.is_none()
                && let Self::Project(_, previous) = self
            {
                return Self::Project(project, previous.clone());
            }
        }
        Self::resolved(project, directory)
    }

    pub fn picker_update(
        &self,
        event: &ProjectEvent,
        directory: impl FnOnce(&Selection) -> Option<ProjectDirectory>,
    ) -> PickerUpdate {
        let target = match event {
            ProjectEvent::Close => None,
            ProjectEvent::Changed => self.selection().and_then(|project| {
                let folder = directory(project)?;
                Some(Self::resolved(project.clone(), Some(folder)))
            }),
            ProjectEvent::Selected(None) => Some(Self::Scratch),
            ProjectEvent::Selected(Some(project)) => Some(match directory(project) {
                Some(folder) => Self::resolved(project.clone(), Some(folder)),
                None => Self::Pending(project.clone()),
            }),
        };
        PickerUpdate {
            target,
            dismiss: !matches!(event, ProjectEvent::Changed),
        }
    }

    pub fn resolved(mut selection: Selection, directory: Option<ProjectDirectory>) -> Self {
        let Some(directory) = directory else {
            return Self::Pending(selection);
        };
        if !directory.is_git {
            selection.new_worktree = false;
        }
        Self::Project(selection, directory)
    }

    pub fn missing(&self) -> Option<&desktop_projects::MissingCheckout> {
        if let Self::Missing(missing) = self {
            Some(missing)
        } else {
            None
        }
    }

    pub fn pending(&self) -> bool {
        matches!(self, Self::Pending(_))
    }

    pub fn pane(&self) -> Option<&str> {
        match self {
            Self::Pane(tab) => Some(&tab.pane),
            _ => None,
        }
    }

    pub fn selection(&self) -> Option<&Selection> {
        match self {
            Self::Pending(selection) | Self::Project(selection, _) => Some(selection),
            _ => None,
        }
    }

    pub fn cwd(&self) -> Option<&str> {
        match self {
            Self::Project(_, directory) => Some(&directory.path),
            _ => None,
        }
    }

    pub fn location(&self) -> Option<&Selection> {
        match self {
            Self::Project(selection, directory) if directory.is_git => Some(selection),
            _ => None,
        }
    }

    pub fn picker(&self, control: Control) -> Option<PickerTarget> {
        match control {
            Control::Project if self.pane().is_none() => {
                Some(PickerTarget::Projects(self.selection().cloned()))
            }
            Control::Project => None,
            Control::Location => self.location().cloned().map(PickerTarget::RunLocation),
        }
    }

    pub fn same_destination(&self, next: &Self) -> bool {
        match (self.selection(), next.selection()) {
            (Some(old), Some(new)) => {
                old.id.eq_ignore_ascii_case(&new.id) && old.new_worktree == new.new_worktree
            }
            (None, None) => self.pane() == next.pane() && self.missing() == next.missing(),
            _ => false,
        }
    }
}
