# Tabs, splits, floating panes and focus

## Left

- [ ] (M) Keep my last resize if I quit during a drag and reopen separate windows in the same places.
- [ ] (M) Switch from Swift without losing my layout, floating pane positions or local drafts. Going back to Swift must leave its tabs untouched. waits for client-mac
- [ ] (S) Match Swift’s New Tab spacing and selection in short splits, including the last choice and “No matching options”. waits for swift-reference
- [ ] (S) See Desktop and Simulator appear and disappear as a remote machine changes what it supports. waits for client-mac
- [ ] (M) Keep the Side Chat composer in place while sending and match the Swift transition. Retry a promotion or mode change the server refuses without starting another chat.
- [ ] (M) Open File at my workspace folder and browse to a file without typing its full path. Keep a preview open when I edit it. waits for client-files
- [ ] (L) Open and navigate a Browser tab here and come back to the same address. waits for client-files
- [ ] (M) Switch between chats, terminals, files and Changes and have the title, icon, activity, inspector and keyboard follow the active pane. Hidden panes must never take my typing or drops.
- [ ] (M) Open, select, rename and reorder tabs from the sidebar, move a whole tab into a split and still reach every tab with the sidebar folded.
- [ ] (M) Use ⌘1–9, ⌘⇧T, ⌘W and the tab and workspace shortcuts with the sidebar open or closed. Find Close Tab, left and up splits and all four focus directions in the command palette. waits for client-keyboard
- [ ] (M) Split in all four directions with the same spring as Swift. Move focus by direction or cycle through the panes and see which one is active.
- [ ] (M) Use the compact pane header and its menu on the pane I point at, even when another pane has focus. Let chat messages scroll under the header.
- [ ] (L) Resize and drag at 120 Hz while a chat streams and a terminal prints. Follow the pointer without dropped frames and let hidden panes sleep. waits for client-files
- [ ] (M) See exactly where a pane will land at each edge. Reject drops onto itself or into too little space, and close up the old gap.
- [ ] (M) Close a background tab without moving my selection. Pick a neighbor when the active tab closes here or on another device. Protect the main chat and ask before closing the last window.
- [ ] (M) Cancel closing a working chat without stopping it, or confirm and stop only that chat. Remember “Do not ask me again” after quitting.
- [ ] (M) Reopen up to 20 recent panes near their old positions with chat drafts, file edits and undo intact. Skip blank tabs, unavailable chats and children whose parent is gone.
- [ ] (M) Reopen a terminal at the same scroll position, including after missed output or a reconnect, and tell me if the old process ended. waits for client-files
- [ ] (M) Keep my arrangement when a machine goes offline. Show an unavailable pane in place, fill the first empty tab when it returns and leave just one blank tab after the last remote pane closes.
- [ ] (L) Keep changes made offline through a restart and sync them on reconnect without undoing newer changes from another device. waits for client-foundation
- [ ] (M) If the server refuses a move, rename, open or close, explain why and restore the original split, focus and unsent work without duplicating a pane.
- [ ] (M) Float, raise, move, resize, close and return a pane to the same slot. Leave one pane docked, prevent splitting a floating pane and bring stranded cards back on screen.
- [ ] (M) Move a pane to its own window, type there while another workspace is open and return it without losing its contents. Keep previews and close prompts in the right window.
- [ ] (M) Keep many chats open without slowing down. Release the oldest idle chats above twelve while keeping connecting, working, waiting and active-goal chats alive.
- [ ] (M) Open a bot’s shared panes as splits and keep the draft, focus and sizes through Thread, Agent, Full and bot switches. Hide tab and reopen commands where there are no tabs.
- [ ] (M) Open Desktop and Simulator in splits, switch away and back and reopen the same display or device. waits for client-desktops and client-simulators
- [ ] (M) Find installed plugin panes as they load, open them and reopen them with their settings. waits for client-plugins
- [ ] (S) Browse and cycle archived tabs without being able to change their layout.
- [ ] (S) Hear a beep as well as an accessible explanation when I try to close a protected pane. waits for app-life
- [ ] (S) Never make the sidebar narrower than 260 points, as in Swift. It can go down to 220 now, and below 254 the Bots and Code switch has no room and disappears.

## Open and arrange

Side Chat uses this workspace’s machine and project. The composer keeps its text until the server confirms the pane promotion and delivery takes the prompt. After Reopen, focus waits for the new field to mount. On Linux a scratch server accepted the first message in a split and the reply stayed there. A failed first send kept the draft and Plan mode through a restart with the scratch server offline at send time. After reconnecting, the reply arrived in the same split with Plan selected. Refusals after reserving the pane or creating the session still use scripted answers. The saved layout keeps the draft identity alongside the shared pane until delivery so retries can reuse the same destination.

On macOS, New Tab excludes this Mac as Swift does. On Linux, a server can offer a separate virtual desktop on the same host. New Tab uses the inspector’s desktop support check so a person can reach that setup from either place. Both menus refresh when the server reports a change.

New Tab scrolls inside a short split with 20 points of space around the picker. Arrow keys reveal the selected row. Wrapping to the first result brings the search field back into view. Checked on Linux against the scratch server at 1280 × 620, including empty results and opening Changes.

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

**Workspace records.** `client.pages.Layouts.read` takes the startup rows with prefix `workspace-layout.` from Values and the optional Swift row. Use `Layouts.open` when a workspace first becomes available. The page offers a `LayoutWrite` through `take_layout_write` after a change. Submit it on the layout line in order, then deliver `layout_saved` with the same request ID. Only the newest request can report a save failure. Retry with `retry_layout`. Divider and card drags save on release.

**Relaunch.** Before the first frame the client reads `workspace-layout.*` from client.sqlite. Changes go to the storage worker in batches. A failed read disables writes for this run to protect the saved arrangement. A failed save can be retried. Restored local drafts use the same Side Chat title as new ones so switching tabs after launch keeps the title consistent.

**Import from Swift.** The page loader takes a workspace record and an optional read-only copy of Swift’s `device-layout-v1`. Only a missing workspace record permits import. A matching machine and workspace supply the saved tab, group identities, focus and split fractions. The selected pane of each group takes its current contents from navigation. Other shared panes remain available as tabs. Stale references create no server writes. The loader skips previews and keeps the original pane ID for the composer to look up local drafts.

**Reopen in Blood.** The title menu names the next pane before opening it. Removing an unavailable chat from history can otherwise make Reopen bring back an unexpected older tab. Reopen Terminal keeps the screen, scroll position and session address. A session can end while the pane is closed. Missed output requires replay on return. A reopened chat keeps its unsent draft and asks for a current transcript. A pane disappearing from navigation acknowledges Close. It takes session news to establish that the chat or its owner is gone.

## Parity check

Closing an inactive tab or split preserves the current selection. Closing the active tab chooses a neighbor even when the close arrives remotely. Client preference `floatingPanes` stores workspace/leaf pairs, frames and stacking order. Protect connecting chats, background-task waits and active goals from idle eviction.

Related Swift tests include [WorkspaceClosing](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/WorkspaceClosingTests.swift), [FloatingPanes](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/FloatingPanesTests.swift), [WorkspaceFloatingLayout](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/WorkspaceFloatingLayoutTests.swift).

## Blood parity checklist

| Behavior                   | Swift reference                                        | Blood implementation and remaining checks                                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Active tab and pane        | WorkspaceDeck, WorkspaceSplitView                      | Pages keep a tab per workspace, a focused leaf per tree and one controller per leaf. Check inspector changes for every kind of pane.                                                                                                              |
| Header and focus           | SplitLeafHeader, PaneMenuItems                         | The 28-point header uses an 18-point icon slot, a medium 11.5-point title and a Pane actions menu. The inactive content takes a 30% window tint. Keyboard focus stays visible on controls. Chat content still needs to scroll beneath the header. |
| Open and search            | NewTabPageView                                         | Bots omit Side Chat. Desktop needs a remote screen or Linux setup. Simulator needs an online host with simulator support. File takes a path. Side Chat opens a draft. Browser opens a placeholder. Plugin discovery remains open.                 |
| Empty and remote pages     | WorkspacePaneReconciler                                | The first remote pane replaces an initial blank. The last removal leaves a stable blank. Restoration currently drops missing descriptors and needs to distinguish unavailable content from a deletion.                                            |
| Tab management             | SidebarTabRow, SessionContainerView+WorkspaceTabs      | The sidebar owns selection, rename and order. Moving a tab brings its tree and floating cards. The title menu also works with the sidebar folded.                                                                                                 |
| Split, focus and size      | WorkspaceSplitLayoutSnapshot, SplitDividerGrip         | Four directions, spatial and cyclic focus, 13-point grips, 1-point lines and minimum sizes. A split uses the 0.22-second smooth spring. Measure latency independently of recorded film playback.                                                  |
| Drag                       | WorkspaceSplitDragCoordinator                          | Reject self drops and undersized results. A 2-point inset preview shows the actual final rectangle after removing the source. This avoids promising half of a target that grows as its sibling moves away.                                        |
| Floating and other windows | FloatingPaneOverlay, WorkspaceFloatingLayout           | Floating cards preserve tree locations and stacking, resize and return. Move to New Window keeps the controller live. Native close returns it to its slot. Close Pane uses the normal confirmation flow.                                          |
| Hidden leaves and bots     | SessionContainerView+HiddenLeaves, WorkspaceDeckPolicy | The selected bot uses one dock. Thread, Full and Agent cover it. Returning restores the draft, focused leaf and fractions. Pending edits can finish offscreen. Verify terminal suspension and folding shared panes into the dock.                 |
| Close and warning          | WorkspaceClosing, SessionStore+CloseConfirmation       | Main chat protection, final window alert, stop confirmation and preference exist. Rejected actions announce the reason. Verify audible feedback, cancellation and restoring the original controller after a server refusal.                       |
| Reopen                     | SessionContainerView+ReopenPane                        | Up to 20 nonempty entries per workspace. Reopen keeps terminal and chat controllers and reuses the editor cache. Session updates prune unavailable chats and children of missing owners. A terminal process can end while closed.                 |
| Keyboard and archive       | WorkspaceLayoutCommands                                | Test tab and split stepping, hidden sidebar, workspace-only stepping and read-only archives. Coordinate numbered selection, reopen and directional commands with the shortcut owner.                                                              |
| Idle controllers           | SessionStore+Eviction                                  | Verify the limit of 12 idle chats with the conversation owner. Connecting, working, waiting and active-goal sessions must stay loaded.                                                                                                            |
| Restore and sync           | DeviceLayoutStore, WorkspacePaneReconciler             | The device codec stores tab order, selection, nested shares, leaf identity and floating frames. Navigation carries shared descriptors and positions. Verify offline and signed update recovery with real saved records.                           |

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
