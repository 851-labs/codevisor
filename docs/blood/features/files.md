# File tree, search and transfers

## Left

- [ ] (M) Match Open File in light and dark while browsing a folder and searching. waits for a picture of it from the Swift app on a Mac. The steps to it are in reference.json.
- [ ] (S) Check on Windows that several files can be copied and dragged into other apps. On a Mac both work, also from another machine.

## Browse and move

- Open Inspector → Files for current checkout. Show No Folder separately from No Files, loading directory, unreadable subtree and offline machine. Fold nested paths, expand on demand, reveal active file, retain valid selection on refresh. Preview or open permanently in a tab.
- Open File picker shows current and recent files and scoped search. Distinguish loading, searching, empty folder, no matches, partial search, limit reached and failed listing with refresh/retry. Expose hidden files where supported. Keep long paths distinguishable.
- Click, extend range or toggle individual entries. ↑/↓ move, Shift extends, → expands, ← collapses, ⌘↑ parent, ⌘↓ or ⌘O opens, Space previews, Return renames, typing selects by prefix. ⌘A selects all, ⌘C copies, ⌘Delete removes. Context actions include Rename, Copy, Copy Path, Open in New Tab, Preview, Add to Chat and download as available.
- Drag files out, into chat or into a folder. Keep both top-level entries on a name collision. Recreate nested folders and upload up to four files concurrently inside the new destination. Stage remote selections, copy files or directory archives, track uploading/copying/deleting, dismiss status and report failures. Propagate rename to open paths. Local Move to Trash and permanent remote Delete have different recovery guarantees. Warn before irreversible remote deletion. Saved attachments have no source-tree editing.

Uploads, renames and deletions wait in one line, and the one that runs shows under the list with how much of it is done. What fails stays there with its reason and Try Again, which sends only what hasn't arrived: a folder that is there already is filled up, not made a second time. Dropped files light up the folder they will go into, and a closed one opens after a moment. Links in a dropped folder stay behind, because they can lead out of it or in circles. On this computer ⌘Delete moves to the Trash (Delete on Linux and Windows, where it is the Recycle Bin), and a disk without one says so instead of deleting for good.

Copy, Download and a drag take all that is selected, folders too. What another machine has comes here first, and a folder comes as one archive. Downloads get a name that nothing in the folder has, and the line under the list opens that folder. A drag of remote files begins once they are here, if the button is still down then. Let go where they came from, nothing is doubled.

A folder with a hundred thousand files lists in about a second, which is mostly the server, and scrolls in under a millisecond a frame. The open folders are looked at again every five seconds, and less often when that takes long. Each workspace keeps the folders that are open in it, also after a restart.

## State and service

User defaults `fileRecents.{machine}.{root}` keep 20 within-root files. Pane location survives via layout. Selection, search and progress are transient. Under `/v1/fs` use `/entries?path=…&showHidden=…`, `/search`, `/file` (GET, HEAD and transfer writes), `/archive`, `/mkdir`, `/move`, `/delete`. Attachments use `/v1/files/{id}`. GET `/v1/workspaces/{id}/files` provides Git marks separately from listings. Refresh affected directories after operations and checkout changes. No independent tree event socket.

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
