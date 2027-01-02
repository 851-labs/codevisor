# Editor, drafts and conflicts

## Left

- [ ] (S) Share a file from File Actions using the system share sheet.

## Open and edit

- Open in a file pane from tree, link or picker, including a pending line jump. Reuse an open path. A temporary tab appears in italics. Reuse that preview for another file without taking tree focus. Double-click the sidebar tab or open permanently to keep it. Tabless bot workspaces omit Open in Tab. Choose Preview/Source or Show Editor as supported. Retain selection, focus and undo across pane updates. Show line numbers and syntax highlighting. Allow long text to scroll without moving the requested line on delayed load.
- Distinguish opening, clean, modified, saving, retryable failure, unavailable, missing and non-text. Draft and sent attachments are read-only with different explanations. Keep local text visible if the machine disconnects. A changed file type may end editability.
- Schedule autosave on edit. Save against the loaded version. Reconcile edits typed during a save before clearing dirty state. Reload from Machine with care around unsaved work. Briefly tolerate disappearance during atomic replacement. Missing files offer Restore File where possible.
- A competing version opens Review Changes with Your edits and On the machine. Use Machine Version adopts disk contents. Keep My Edits preserves local changes against the new version. Retry failed loads or saves. A recovery draft can outlive a closed window.
- ⌘S Save, ⌘F Find in File, Show Replace, replace selection, close find, ⌃G Go to Line, standard Cut/Copy/Paste/Select All and Undo/Redo. File Actions also exposes reload, new tab and transfers. Scope menu actions to the focused editor.

An HTML file shows as a page with the styles, scripts, pictures and films that it uses. The client serves them to that page alone, at an address on this computer that nobody can guess, from the folder of the file and the checkout. A path from the top of a site is looked for in both. The page remembers nothing, keeps its place when a file that it uses changes, and shows edits that aren't saved yet. A click opens files of the checkout in the app, pages as pages, and other addresses in a browser tab. Chromium here plays WebM and no H.264. A Markdown file finds its pictures and links in the same way, also above its folder but never outside the checkout.

The view follows the caret to all sides, and stays where a person has scrolled it while the file is saved. A file of 4 MB, the largest that the server opens, takes about a millisecond of each frame while it is scrolled or typed in, also when it is a single line.

## Relaunch and wire

`FileDrafts` stores local recovery snapshots. Machine file contents and version remain authoritative for clean documents. Pane descriptors keep location. Find query and undo belong to the live editor. GET `/v1/fs/document?path=…`, PUT content with version, POST to recreate. HEAD/GET `/v1/fs/file` checks version or reads bytes. Reconcile on local rename, reload and save response without a separate edit stream.

**Reconsider** A disappearing file can be a temporary replacement. Avoid a destructive restore prompt until the one-second grace check completes.

## Parity check

Type during save, then receive a stale refresh. Save the latest revision, retain selection and keep newer text. Undo back to saved contents clears dirty state. Renaming a document must preserve visible edits while it loads.

Related Swift tests include [FileDocumentModel](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/FileDocumentModelTests.swift), [FileEditorSession](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/FileEditorSessionTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Panes` — [FilePane.swift](../../../apps/macos/Codevisor/Features/Panes/FilePane.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [FilePaneModel.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FilePaneModel.swift), [FilePaneToolbar.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FilePaneToolbar.swift), [FileDocumentModel.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileDocumentModel.swift), [FileDocumentStore.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileDocumentStore.swift), [FileDocumentBanners.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileDocumentBanners.swift), [FileConflictView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileConflictView.swift), [FileMissingView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileMissingView.swift), [FileEditorSessions.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileEditorSessions.swift), [FileEditorSession.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileEditorSession.swift), [MacFileEditor.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/MacFileEditor.swift), [MacFileLineGutter.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/MacFileLineGutter.swift), [FileSourceTextView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileSourceTextView.swift), [FileEditorHighlighting.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileEditorHighlighting.swift), [FileFindBar.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileFindBar.swift)
- `apps/macos/Codevisor/Features/Sidebar` — [FileCommands.swift](../../../apps/macos/Codevisor/Features/Sidebar/FileCommands.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Documents.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Documents.swift)
- Additional sources — [SessionContainerView+Documents.swift](../../../apps/macos/Codevisor/Features/Session/SessionContainerView+Documents.swift)

[All areas](README.md)
