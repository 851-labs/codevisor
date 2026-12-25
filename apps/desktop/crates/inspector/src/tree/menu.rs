use super::*;
use crate::widgets::copy;

#[derive(Clone, Copy)]
pub(super) enum Action {
    Open,
    Search,
    Diff,
    Insert,
    CopyFiles,
    Copy,
    Relative,
    Rename,
    Download,
    SaveAs,
    Delete,
    InFolder(FolderAction),
}

#[derive(Clone, Copy)]
pub(super) enum FolderAction {
    NewFile,
    NewFolder,
    Upload,
}

impl Action {
    pub(super) fn changes_files(self) -> bool {
        matches!(
            self,
            Self::Rename
                | Self::Delete
                | Self::InFolder(FolderAction::NewFile | FolderAction::NewFolder)
        )
    }

    pub(super) fn menu(
        directory: bool,
        multiple: bool,
        delete_title: &'static str,
    ) -> Vec<(Self, &'static str)> {
        let mut items = vec![(Self::Open, "Open")];
        if directory {
            items.extend([
                (Self::Search, "Search in Folder…"),
                (Self::InFolder(FolderAction::NewFile), "New File…"),
                (Self::InFolder(FolderAction::NewFolder), "New Folder…"),
                (Self::InFolder(FolderAction::Upload), "Upload…"),
            ]);
        } else {
            items.push((Self::Diff, "View Changes"));
        }
        items.extend([
            (Self::Insert, "Insert Path in Chat"),
            (Self::CopyFiles, "Copy"),
            (Self::Copy, "Copy Path"),
            (Self::Relative, "Copy Relative Path"),
            (Self::Download, "Download"),
            (
                Self::SaveAs,
                if multiple {
                    "Save to Folder…"
                } else if directory {
                    "Save Archive As…"
                } else {
                    "Save As…"
                },
            ),
            (Self::Rename, "Rename…"),
            (Self::Delete, delete_title),
        ]);
        items
    }
}

impl Tree {
    pub(super) fn perform(
        &mut self,
        action: Action,
        entry: &Arc<Entry>,
        win: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let path = entry.path.clone();
        let Some(ix) = self.model.row_index(entry) else {
            return;
        };
        if matches!(
            action,
            Action::CopyFiles
                | Action::Copy
                | Action::Relative
                | Action::Download
                | Action::SaveAs
                | Action::Delete
        ) {
            self.model.select_context(ix);
            cx.notify();
        }
        match action {
            Action::Open => self.activate(ix, Open::Keep, win, cx),
            Action::Search => self.search_in_folder(&path, win, cx),
            Action::Diff => cx.emit(InspectorEvent::OpenDiff(path)),
            Action::Insert => cx.emit(InspectorEvent::Insert(paths::relative(
                &self.model.root,
                &path,
            ))),
            Action::CopyFiles => self.copy_selection(cx),
            Action::Copy | Action::Relative => {
                let paths = self.model.selected_paths();
                if matches!(action, Action::Relative) {
                    copy(
                        paths
                            .iter()
                            .map(|p| paths::relative(&self.model.root, p))
                            .collect::<Vec<_>>()
                            .join("\n"),
                        cx,
                    )
                } else {
                    copy(paths.join("\n"), cx)
                }
            }
            Action::Rename => self.begin(Edit::Rename(path), win, cx),
            Action::Download => self.download(win, cx),
            Action::SaveAs => self.save_as(cx),
            Action::Delete => self.delete(win, cx),
            Action::InFolder(action) => self.in_folder(action, path, win, cx),
        }
    }

    pub(super) fn in_folder(
        &mut self,
        action: FolderAction,
        path: String,
        win: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match action {
            FolderAction::NewFile => self.begin(Edit::File(path), win, cx),
            FolderAction::NewFolder => self.begin(Edit::Folder(path), win, cx),
            FolderAction::Upload => self.pick(path, cx),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Action;

    #[test]
    fn files_and_folders_offer_both_direct_download_and_a_save_destination() {
        for (folder, alternative) in [(false, "Save As…"), (true, "Save Archive As…")] {
            let labels: Vec<_> = Action::menu(folder, false, "Delete")
                .into_iter()
                .map(|(_, label)| label)
                .collect();
            assert!(
                labels
                    .windows(2)
                    .any(|pair| pair == ["Download", alternative])
            );
        }
    }

    #[test]
    fn a_group_can_be_saved_to_one_folder() {
        for folder in [true, false] {
            let menu = Action::menu(folder, true, "Delete");
            assert!(
                menu.iter()
                    .any(|(action, label)| matches!(action, Action::SaveAs)
                        && *label == "Save to Folder…")
            );
        }
    }
}
