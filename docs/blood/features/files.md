# File tree, search and transfers

## Left

- [ ] (M) Browse and search the current folder in Open File instead of entering a path by hand.
- [ ] (S) Reopen one of the last 20 files for this machine and checkout. Move reopened files to the top and keep the order across restarts.
- [ ] (S) In Open File, distinguish loading, searching, empty folders, no matches and failed listings. Retry, show hidden files and tell long paths apart.
- [ ] (S) Keep both the search limit and skipped folders visible with real results, even when there are matches.
- [ ] (S) See the first folder directly under Files, with the same row spacing, file order and colored file icons as in Swift. Keep search and upload within reach.
- [ ] (M) Reveal the active file when I switch tabs. Keep my selection and expanded folders when another tool changes the checkout.
- [ ] (M) See Git colors for files changed in my checkout.
- [ ] (S) Tell an empty folder from a missing checkout, a folder I can’t read or an offline machine. Retry just the failed folder.
- [ ] (S) Grow or shrink a selection with Shift, toggle individual rows and return to one row with an arrow key. Start a new name search after a pause.
- [ ] (S) Use ⌘↑ for the parent, ⌘↓ or ⌘O to open and ⌘A to select all.
- [ ] (M) Preview with Space or the menu, open permanently in a new tab or add the selection to chat without editing a saved attachment.
- [ ] (M) Rename with Return or the menu and follow the new path in open tabs, drafts and nested folders.
- [ ] (M) Use ⌘Delete to move local selections to Trash. Warn before permanently deleting remote selections and report anything that could not be removed.
- [ ] (M) Copy selected files with ⌘C or the menu, drag files out or into chat and download folders as archives.
- [ ] (L) Drop files or whole folders onto the intended folder. Recreate nested folders, keep both names on collisions and upload up to four files at once.
- [ ] (M) Follow progress while remote selections are prepared, uploaded, copied or deleted. Dismiss finished work and retry failures without repeating completed transfers.

## Browse and move

- Open Inspector → Files for current checkout. Show No Folder separately from No Files, loading directory, unreadable subtree and offline machine. Fold nested paths, expand on demand, reveal active file, retain valid selection on refresh. Preview or open permanently in a tab.
- Open File picker shows current and recent files and scoped search. Distinguish loading, searching, empty folder, no matches, partial search, limit reached and failed listing with refresh/retry. Expose hidden files where supported. Keep long paths distinguishable.
- Click, extend range or toggle individual entries. ↑/↓ move, Shift extends, → expands, ← collapses, ⌘↑ parent, ⌘↓ or ⌘O opens, Space previews, Return renames, typing selects by prefix. ⌘A selects all, ⌘C copies, ⌘Delete removes. Context actions include Rename, Copy, Copy Path, Open in New Tab, Preview, Add to Chat and download as available.
- Drag files out, into chat or into a folder. Keep both top-level entries on a name collision. Recreate nested folders and upload up to four files concurrently inside the new destination. Stage remote selections, copy files or directory archives, track uploading/copying/deleting, dismiss status and report failures. Propagate rename to open paths. Local Move to Trash and permanent remote Delete have different recovery guarantees. Warn before irreversible remote deletion. Saved attachments have no source-tree editing.

## State and service

User defaults `fileRecents.{machine}.{root}` keep 20 within-root files. Pane location survives via layout. Selection, search and progress are transient. Under `/v1/fs` use `/entries?path=…&showHidden=…`, `/search`, `/file` (GET, HEAD and transfer writes), `/archive`, `/mkdir`, `/move`, `/delete`. Attachments use `/v1/files/{id}`. Refresh affected directories after operations and checkout changes. No independent tree event socket.

**Reconsider** Search limit and partially unreadable results can look complete. Keep both qualifications visible even with matches.

## Parity check

Shift selection grows and shrinks around its anchor. Plain arrows collapse multiple selection and stop at boundaries. Type-select resets after a pause. Reopening a recent path moves it to the front only for its own machine and root.

Related Swift tests include [FileTreeSelection](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/FileTreeSelectionTests.swift), [FileExplorerSearch](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/FileExplorerSearchTests.swift), [FileRecents](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/FileRecentsTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Session` — [WorkspaceInspectorFileTreeView.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorFileTreeView.swift), [WorkspaceInspectorFileTreeModel.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorFileTreeModel.swift), [WorkspaceInspectorFileTreeFolding.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorFileTreeFolding.swift), [WorkspaceFileRemoval.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceFileRemoval.swift), [WorkspaceFileTransfers.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceFileTransfers.swift), [WorkspaceFileTransferOperations.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceFileTransferOperations.swift), [FileClipboard.swift](../../../apps/macos/Codevisor/Features/Session/FileClipboard.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [FileTreeSelection.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileTreeSelection.swift), [FileTreeKeyCommand.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileTreeKeyCommand.swift), [TypeSelectBuffer.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/TypeSelectBuffer.swift), [FileBrowserView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileBrowserView.swift), [FileExplorerSearch.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileExplorerSearch.swift), [FileRecents.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileRecents.swift), [MacFileOpenPicker.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/MacFileOpenPicker.swift)
- `apps/macos/Codevisor/Features/FileLightbox` — [MacFileTransfers.swift](../../../apps/macos/Codevisor/Features/FileLightbox/MacFileTransfers.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Documents.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Documents.swift), [CodevisorServerClient+FileTransfers.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+FileTransfers.swift)

[All areas](README.md)
