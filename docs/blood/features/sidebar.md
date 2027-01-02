# Sidebar, workspaces and history

## Left

Compared point by point with the Swift sidebar on a scratch server, on January 1, 2027. What people do every hour comes first. Folding, pinning, sorting by hand, restoring, paging through the archive, keyboard steps and 2,000 rows already work as in Swift, and neither app selects several rows.

- [ ] (S) A side tab with a chat or a terminal agent shows its state where its symbol is (works, new, failed, asks), and a chat’s menu has Mark as Read or Unread.
- [ ] (S) Not tried yet: a real account with two machines, and the menus and a trackpad on a Mac.

## Find and organize work

- Show or collapse the sidebar, resize its column, switch between Code and Bots when enabled. Start in Code. Remember a destination per mode. A deep link or selection switches to its owning mode. Keep Back and Forward across modes, discard forward history on a new choice.
- Code lists known machines’ workspaces. Exclude bot homes. Keep parent and child relationships, reveal the selected descendant, account for quiet children, missing or archived parents and eligible pinned forks. Always show side tabs under their workspace, select a particular tab, close or drag tabs. The name of a file that was only looked at leans, and the next file takes its tab, until it is edited, split or double-clicked. Selection follows the detail view and scrolls into view.
- Place pins first, then named sections (including empty ones), then the remaining roots. Grouping offers None, Project or Machine. Keep the automatic choice until the user chooses explicitly. Combine copies of the same repository. Leave projectless rows loose. Use Unknown Project until metadata arrives. Show a project or machine only while it holds a workspace. A group’s New Chat targets that project on the preferred machine if available, otherwise its member machine.
- Collapse individual headings or whole lists. Drag rows between insertion gaps or onto a section or pin header, or onto the title of the list to take them out of a section, and suppress hover controls meanwhile. The row stays pale in its place, a glass card with its symbol and words follows the pointer up and down, and a line with a ring or a filled header shows where it would go. The middle of the card counts, also with the pointer beside the list. A workspace passes others with all that is under them, side tabs only pass each other, and the workspaces of a machine or project stay in that or go to a section. Grouped by project, a workspace without one stands between the projects: first until somebody places it, and it goes past each project as a whole. Escape leaves everything as it was. Reorder headers independently, also the sections of bots. New Section, Rename Section, Move Up/Down, Delete Section and Move to Section change filing, and a small sheet over the window asks for a name. Moving a pinned row to a section keeps its pin. Deleting a heading preserves its work.
- Properties toggles PR, machine, status, project, branch and handle. It and Grouping are in the menu of the list, which New Chat and the headings have too. Omit duplicate title or heading detail. Keep working, input required, unread, unread error, disconnected and selected distinguishable at narrow widths. A pull request is a symbol in the color of its state, or of its checks while it is open, and its number and title are in the tooltip. Like the machine beside it, it makes room for the buttons under the pointer. The inspector opens it. Moving dots stand for work and for a sandbox that is being set up, an hourglass for a chat that waits for its agents, and a gauge for the usage limit. Refresh Git decoration for visible work. Preserve hover actions, context menus and accessibility actions.

## Selection and recovery

- With no selection allow New Chat or a blank mode. Wait for cached or catching-up machines before declaring a saved selection gone. Cancel pending restoration on manual navigation. Retain unreachable entries while offline. Show sync and update status in the footer.
- The menu of a row is about that row: Mark as Read or Unread for one with a chat, Pin or Unpin, Rename, Move to Section, and Archive, with its keys if the workspace is open. A fork under another workspace has no Move to Section, as it is filed with that. A side tab has Close Tab, an archived workspace Restore, and a machine or project Collapse and New Chat. Archiving the open workspace opens the row that moves up into its place, else the one above, else the nearest in another group, before the server answers. So does an archive from another device. Archiving a local draft discards it and withdraws pending sessions. Synced sandboxes require acceptance and may restore from a saved sandbox.
- Archived starts collapsed, with what was archived last at the top. Expand in tens with Show More. Select main tab, cycle tabs, Restore. Draw archived rows paler, without status words: a red dot for a failed one, a blue one for an unread one. Show archived chats read-only, No Chat History for missing content, Empty Tab, Terminal Ended or a restore prompt for other tools.

## Keys

⌘B toggles the sidebar, ⌘⌥←/→ switches Bots/Code, ⌘[ and ⌘] go back/forward. ⌘⇧[ and ⌘⇧] step visible entries including New Chat, nested tabs and archived rows, skipping headers and Show More. Hidden sidebar switches these to tabs. ⌘⌥↑/↓ steps workspaces. ⌘N starts a chat, ⌘⇧A archives the current workspace or bot, ⌘K searches.

## Relaunch and service

Client preferences in `client.sqlite` retain `sidebar.mode` (legacy `chat` means Bots), `sidebar.lastSelections`, `sidebar.collapsed`, `sidebar.collapsedGroups` and expansion flags. Sync `sidebar.grouping`, `sidebar.pinnedWorkspaces`, `sidebar.machineOrder`, `sidebar.projectOrder` and row details. `machines.lastKnownAccountMachineCount` stays on this computer, so that the list is grouped before the account answers. Per-property keys override the legacy list. Handle honors the former worktree preference. Sync `workspace-sections` entries by `section:` and `member:`. Back stack, drag and archive page depth are transient.

The profile worker reads the local rows at launch and writes changes off the window thread. A narrow window temporarily hides a column without changing the saved collapse preference. A saved session can reopen through its parent workspace. A late reply for another machine cannot clear a pending selection. Changing the Code selection preserves the existing Bots record.

GET `/v1/navigation` and `navigation.changed` on `/v1/events/socket` drive membership. PATCH `/v1/workspaces/{id}` for name/custom flag, archive or position with expected revision. Session read/unread goes to `/v1/sessions/{id}/read` or `/unread`. PUT `/v1/sync/{namespace}` and `sync.changed` carry preferences and sections.

**Archive failures** The Blood client rolls back a refused archive, including HTTP 404 and 405, and shows the reason with a retry action. Treating either status as success can make work disappear and then return on refresh. If a newer navigation snapshot has already removed the workspace, its late HTTP reply cannot put the row back.

## Parity check

Until somebody chooses, the list is flat with one machine and grouped by machine with two or more. Branch is hidden by default. Everything else under Properties shows. Only agent-created children qualify as quiet. Reveal on selection, break cyclic links and nest listed tabs only for multi-tab workspaces. A working child can make its idle parent wait. Keep child errors and questions on the child and suppress stale work on sleeping sandboxes.

Related Swift tests include [SidebarRowStatuses](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/SidebarRowStatusesTests.swift), [SidebarGroupingChoice](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/SidebarGroupingChoiceTests.swift), [SidebarRestore](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/SidebarRestoreTests.swift), [QuietChildren](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/QuietChildrenTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Sidebar` — [SidebarView.swift](../../../apps/macos/Codevisor/Features/Sidebar/SidebarView.swift), [SidebarWorkspaceListing.swift](../../../apps/macos/Codevisor/Features/Sidebar/SidebarWorkspaceListing.swift), [SidebarView+Stepping.swift](../../../apps/macos/Codevisor/Features/Sidebar/SidebarView+Stepping.swift), [SidebarView+Reorder.swift](../../../apps/macos/Codevisor/Features/Sidebar/SidebarView+Reorder.swift), [SidebarView+HeaderReorder.swift](../../../apps/macos/Codevisor/Features/Sidebar/SidebarView+HeaderReorder.swift), [SidebarView+Archive.swift](../../../apps/macos/Codevisor/Features/Sidebar/SidebarView+Archive.swift), [SidebarView+Tabs.swift](../../../apps/macos/Codevisor/Features/Sidebar/SidebarView+Tabs.swift)
- `apps/macos/Codevisor/Features/WorkspaceRow` — [WorkspaceRowMenu.swift](../../../apps/macos/Codevisor/Features/WorkspaceRow/WorkspaceRowMenu.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Sidebar` — [SidebarGrouping.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Sidebar/SidebarGrouping.swift), [SidebarWorkspaceTree.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Sidebar/SidebarWorkspaceTree.swift), [SidebarRowDetail.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Sidebar/SidebarRowDetail.swift)
- `apps/macos/Codevisor/Features/BotList` — [SidebarModeSelectionMemory.swift](../../../apps/macos/Codevisor/Features/BotList/SidebarModeSelectionMemory.swift), [SidebarRestorePlan.swift](../../../apps/macos/Codevisor/Features/BotList/SidebarRestorePlan.swift), [SidebarSelectionHistory.swift](../../../apps/macos/Codevisor/Features/BotList/SidebarSelectionHistory.swift)
- `apps/macos/Codevisor` — [ArchivedWorkspaceRouteView.swift](../../../apps/macos/Codevisor/ArchivedWorkspaceRouteView.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore` — [AppEnvironment+WorkspaceArchive.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/AppEnvironment+WorkspaceArchive.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Sections` — [CustomSectionStore.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Sections/CustomSectionStore.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Workspaces.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Workspaces.swift), [CodevisorServerClient+WorkspaceOrder.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+WorkspaceOrder.swift)

- Additional sources — [SidebarMode.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Sidebar/SidebarMode.swift), [RememberedSidebarSelection.swift](../../../apps/macos/Codevisor/Features/BotList/RememberedSidebarSelection.swift), [SidebarGroupingChoice.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Sidebar/SidebarGroupingChoice.swift), [RootSidebarVisibility.swift](../../../apps/macos/Codevisor/Features/Sidebar/RootSidebarVisibility.swift), [SidebarRowStatuses.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Sidebar/SidebarRowStatuses.swift)

[All areas](README.md)
