# Tabs, splits, floating panes and focus

## Open and arrange

The toolbar shows the active title. Workspace tabs are nested rows in the sidebar. Each split keeps its compact pane header. Moving a row into a split places the whole tab beside the focused pane, including any nested splits. For the active row, the title menu names the destination before moving. It uses the previously selected tab or a neighbor if that tab is gone. This keeps the action available with the sidebar hidden.

- Each workspace remembers an active center tab. Each tab can contain a nested horizontal/vertical tree. A leaf has a selected pane. Keep keyboard focus, tab title/icon, toolbar, activity and inspector on the active content. Keep inactive workspace state without letting hidden pages take commands, drops or first responder.
- New Tab searches available Browser, Terminal, File, Changes, Side Chat, Desktop, Simulator and plugin choices. Surface No matching options, load plugin choices asynchronously and omit unsupported targets. The first arriving remote pane fills an initial placeholder. Closing the last remote pane leaves one stable placeholder. Distinguish a blank tab, a draft chat promoted in place and an unavailable restored pane.
- Rename, reorder, select, close and reopen. Split from the active leaf in four directions. Resize with divider grips, drag a leaf to an edge, preview insertion, reject self drops, collapse empty branches. Traverse adjacent panes spatially and cycle in order. Restore hidden leaves when changing pages. Bot workspaces fold tabs into splits and visiting another bot page can cover every leaf except the conversation.
- Float only when another leaf stays docked in that tab. A floating card belongs to the workspace and retains its place in the tree. Bring to front, move, resize, Return to Workspace or Close. Recover stale flags and avoid floating an entire tab. Preserve the distinction from an independent OS window.
- Close on the final pane or only tab asks whether to close the window. Protect a main chat tab when siblings exist. Reject unclosable panes with a beep. Reject moves that would squeeze a leaf below the allowed minimum. Floating leaves cannot start another split.
- Closing a working chat warns that the agent will stop. Cancel leaves it running. Do not ask me again changes the confirmation preference. Remember up to 20 closes per workspace in memory, excluding blank tabs. Reopen near the original index with a new pane ID. Skip unavailable chats and children whose owner is gone. Reopening a terminal cannot promise its old process. No reopen in tabless mode.

## Keys and limits

⌘T New Tab, ⌘1–9 select, ⌘W Close Split or selected tab according to focus, ⌘⇧T reopen. ⌘D right, ⌘⇧D down, ⌘⌥[ and ⌘⌥] previous/next split. ⌘⇧[ and ⌘⇧] cycle tabs when sidebar hidden. Left/up splits, directional focus, Close Tab and workspace-only tab stepping have commands without default chords.

Many tabs remain navigable from the sidebar. Inactive chat controllers are evicted by recency above 12 idle entries. Keep running sessions alive. Preserve cached structure during disconnection. Archived tabs allow viewing and cycling only.

## Relaunch and wire

`device-layout-v1` in client SQLite saves selected tab, tabs, split trees and drafts. Shared pane descriptors and positions reconcile on `navigation.changed`. PUT/PATCH/DELETE `/v1/workspaces/{workspace}/panes/{pane}`, POST its `/close` and `/promote-chat`. Local visibility changes need no event. `settings` holds working-chat confirmation.

**Reopen in Blood.** The title menu names the next pane before opening it. Removing an unavailable chat from history can otherwise make Reopen bring back an unexpected older tab. For a terminal the menu says “Open New Terminal” because the previous process may have ended.

## Parity check

Closing an inactive tab or split preserves the current selection. Closing the active tab chooses a neighbor even when the close arrives remotely. Client preference `floatingPanes` stores workspace/leaf pairs, frames and stacking order. Protect connecting chats, background-task waits and active goals from idle eviction.

Related Swift tests include [WorkspaceClosing](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/WorkspaceClosingTests.swift), [FloatingPanes](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/FloatingPanesTests.swift), [WorkspaceFloatingLayout](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/WorkspaceFloatingLayoutTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Navigation` — [WindowNavigation.swift](../../../apps/macos/Codevisor/Features/Navigation/WindowNavigation.swift), [WorkspaceDeckPolicy.swift](../../../apps/macos/Codevisor/Features/Navigation/WorkspaceDeckPolicy.swift)
- `apps/macos/Codevisor/Features/Session/WorkspaceDeck` — [WorkspaceDeck.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceDeck/WorkspaceDeck.swift)
- `apps/macos/Codevisor/Features/Session` — [SessionStore.swift](../../../apps/macos/Codevisor/Features/Session/SessionStore.swift), [SessionStore+Eviction.swift](../../../apps/macos/Codevisor/Features/Session/SessionStore+Eviction.swift), [SessionStore+CloseConfirmation.swift](../../../apps/macos/Codevisor/Features/Session/SessionStore+CloseConfirmation.swift), [SessionContainerView+SplitCommands.swift](../../../apps/macos/Codevisor/Features/Session/SessionContainerView+SplitCommands.swift), [SessionContainerView+ReopenPane.swift](../../../apps/macos/Codevisor/Features/Session/SessionContainerView+ReopenPane.swift), [SessionContainerView+HiddenLeaves.swift](../../../apps/macos/Codevisor/Features/Session/SessionContainerView+HiddenLeaves.swift), [SessionContainerView+FloatingPanes.swift](../../../apps/macos/Codevisor/Features/Session/SessionContainerView+FloatingPanes.swift)
- `apps/macos/Codevisor/Features/Panes` — [NewTabPageView.swift](../../../apps/macos/Codevisor/Features/Panes/NewTabPageView.swift), [WorkspaceSplitView.swift](../../../apps/macos/Codevisor/Features/Panes/WorkspaceSplitView.swift), [WorkspaceSplitDragCoordinator.swift](../../../apps/macos/Codevisor/Features/Panes/WorkspaceSplitDragCoordinator.swift), [WorkspaceLayoutPolicy.swift](../../../apps/macos/Codevisor/Features/Panes/WorkspaceLayoutPolicy.swift), [FloatingPaneOverlay.swift](../../../apps/macos/Codevisor/Features/Panes/FloatingPaneOverlay.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Panes` — [WorkspaceFloatingLayout.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Panes/WorkspaceFloatingLayout.swift), [SplitNode.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Panes/SplitNode.swift), [WorkspacePaneReconciler.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Panes/WorkspacePaneReconciler.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Sync` — [DeviceLayoutStore.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Sync/DeviceLayoutStore.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Projects.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Projects.swift)

- Additional sources — [SessionContainerView+WorkspaceTabs.swift](../../../apps/macos/Codevisor/Features/Session/SessionContainerView+WorkspaceTabs.swift), [WorkspaceSyncModel+KeepTab.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/WorkspaceSyncModel+KeepTab.swift), [SidebarTabRow.swift](../../../apps/macos/Codevisor/Features/Sidebar/Views/SidebarTabRow.swift), [FloatingPanes.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Panes/FloatingPanes.swift), [FloatingPaneGeometry.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/FloatingPaneGeometry.swift)

[All areas](README.md)
