# Inspector, agents, tasks and automations

## Left

Items checked only with sample data stay here until they work against a real server and match the Swift pictures in both appearances.

- [ ] (M) Tell unavailable history from an empty child list when following a related chat. waits for a scratch server with unavailable chat history
- [ ] (S) See a child return with an explanation when its machine refuses an archive. waits for a scratch server that rejects archiving
- [ ] (S) Switch to a different project while its checkout has no size yet and see that no details from the previous checkout remain.
- [ ] (M) Open the pull request from Info and see its status change on a connected repository. waits for a scratch repository with a pull request
- [ ] (S) Check that upgrading a Swift profile keeps my inspector visibility, selected tab and independently collapsed sections. waits for a Swift test profile
- [ ] (S) See the same glass rim and symbol shapes on selected tabs as in Swift. waits for client-look
- [ ] (S) Check my weekly reset and the time my allowance will run out against a connected provider, including a change of time zone. waits for a connected test provider
- [ ] (M) See my account, plan, credits and both short and weekly limits for the selected chat. Check unlimited credit, exhausted credit and spending ahead of, on or behind pace with a connected provider. waits for a connected test provider
- [ ] (M) See how much context is used, free or reserved for compaction in an active chat. Check messages, input, cached input, output, reasoning, memory, prompts, tools, agents, skills and instructions against the provider’s counts. waits for a connected test provider
- [ ] (S) Retry a failed usage or context request without losing the other card. waits for a scratch provider that fails one request
- [ ] (M) See how a missing graphics reading differs from zero load. waits for a scratch machine without a graphics reading
- [ ] (M) See background tasks from the main chat and remote machines together. Tell a finished task from one that disappeared or is still waiting for a remote update.
- [ ] (M) Follow long task output as it arrives and copy all of it, including lines above the visible area. waits for a scratch harness with task output
- [ ] (M) Jump from a task to the exact tool in the chat or to its terminal, even when the turn is folded or the chat is not open.
- [ ] (M) Stop a local or remote task, see that the stop is pending and confirm the task is gone after success. waits for a scratch harness with stoppable tasks
- [ ] (S) Browse photos from a server that predates video support. waits for an older scratch server
- [ ] (S) See the site icon next to the name and verify a link opens in my default browser.
- [ ] (M) Open a link inside the current workspace and come back to the chat. waits for client-files
- [ ] (S) Retry a failed page without losing the items above it. waits for a scratch server that rejects a page
- [ ] (M) Open or preview the right desktop from Machine without starting a second viewer. waits for client-desktops
- [ ] (M) See new tasks, child agents and automations as the chat produces output or the workspace changes, without switching tabs.
- [ ] (M) See why a paused automation stopped waking the chat. waits for a paused scratch automation
- [ ] (S) Keep the automation visible if removal fails. waits for a scratch server that refuses removal
- [ ] (M) See where files are mirrored, copy the path and distinguish loading, up to date, sync failure and a failed list request. waits for a second scratch machine
- [ ] (M) Confirm which machine’s mirrored files will be removed and recover if the removal fails. waits for a second scratch machine
- [ ] (S) Hide Machine while a sandbox target is pending or starting and return to Info if necessary. waits for client-sandboxes
- [ ] (S) Open the bot’s full transcript from Debug when Developer Mode is on.
- [ ] (L) On a phone, drag the page and pill together, pause halfway, reverse direction and land by swipe speed and distance with resistance at either end. waits for the phone client
- [ ] (M) On a phone, tap a far tab and see only the neighboring transition. With Reduce Motion, fade the page and pill on tap but still follow my finger on a drag. waits for the phone client
- [ ] (L) On a phone, use row actions, vertical scrolling and the folder or chat back gesture without accidentally switching pages. Stop a coasting list before swiping to another tab. waits for the phone client
- [ ] (L) On a phone, return to each page’s scroll position and header, have neighboring pages ready and stop hidden pages from checking for updates or showing a desktop. waits for the phone client

## Inspect the active workspace

- Media and Links fetch another page when the end comes into view. Keep the previous pages on screen during refresh so switching tabs does not drop the last rows. Pin “Offline · Last known” above the scroll area so it stays visible even on long lists. Link previews come from the workspace machine. A missing preview leaves the original link usable.
- Compact tab arrows sit 16 points inside the pane. An arrow pages by the width between the fades without changing the selection. The Machine tab stays at the leading end when it fits.
- The compact strip clips text to the moving selection and draws each icon once so it stays sharp even when the selection reverses. Reduce Motion moves the selection immediately.
- When the server checks a branch and finds no pull request, Info says “No pull request”. A skipped lookup leaves the row out. This distinguishes a completed check from missing data without showing a decoder error.
- Open a relative by its title, or open a read-only transcript with the machine button. The child row’s context menu offers Archive Agent, including by Shift-F10. The extra confirmation avoids archiving a chat when trying to open it.
- Tasks, Automations and Mirrors each show one compact row per item. Open the row for details. Keep output errors and retry beside the output so retrying does not refresh unrelated cards. The Stop button is named “Stop Task” for assistive technology to distinguish it from stopping the agent.
- Files starts at the same row and uses the same order and 23-point spacing as Swift. The kit draws file-type icons. Git status letters remain visible alongside color, and search and upload sit below the tree to leave the first row in place. Changes opens in a separate pane. Switching from a chat to Changes or a file returns Harness to Info.

- ⌘⌥B Show/Hide Inspector while a workspace is open. Select Info, Harness, Machine, Media, Links or Files. Keep selection visible when tab titles overflow, with fades and left/right controls. Expand sections independently. Update with workspace and session. Hide inapplicable cards.
- One pill marks the selected tab. It slides and stretches from tab to tab on a spring without bounce, about 0.3 seconds. The titles do not move: the part of a title under the pill is semibold and primary, the rest regular and secondary, split exactly at the pill's edge. Clicking again while it moves goes on from where it is. With Reduce Motion it does not slide.
- Info shows project, branch, worktree, size, pull request, machine, parent and children. Open PR, agent, desktop or full transcript. Show child agents, navigate to a child or archive with failure alert. Keep unavailable history distinct from no children.
- Collect main-chat and remote background tasks. Open details, follow output, Show in Chat, jump to tool or terminal, Stop with pending and failure feedback. Distinguish a finished task from an absent one. Handle long output and delayed remote status.
- Show event subscriptions and automation schedule, trigger, event, instructions and next time. Confirm Remove Automation stops future wakes. Surface failures. Mirrors list location and sync state, including load failure, up to date and sync failure. Copy Path or Remove Files.
- Harness shows account, plan, credits, reset and pace including unlimited, exhaustion and on-pace states. Show context used/free, compaction buffer, messages, input/cache/output/reasoning, tools, system prompt, memory, agents, skills and instructions. Machine shows CPU, GPU, memory, disk, connection, measuring/latency and uptime. Keep missing measurements distinct from zero.
- Page media from messages and tools, distinguish images and video duration, open previews. Page links, Copy Link, Open in Default Browser or inside workspace. Show No Media, No Links and Try Again. Treat disconnected results as stale. Disable live task operations without a host.

## Desktop interaction details

- The task button says **Stop Task** so keyboard and screen reader users can distinguish it from the composer’s **Stop**. In the sample conversation, looking up Stop by name selected the composer first. Output stays in the inspector so the conversation remains accessible. Copy Output includes lines outside the visible area.
- Harness uses relative times under a day, then the local weekday and time at the reset or projected exhaustion. It reads the desktop clock on opening, at local midnight and at a reset. Usage polling does not re-read the desktop settings.
- Harness reveals Usage and Context together on the first read. When one fails, its error and Try Again appear alongside the available measurements. Retrying keeps the successful card visible.
- Machine times a separate health request on the worker. **Latency** excludes the stats request, the queue and the wait for the next window frame. It refreshes with visible stats. Disconnection keeps the last successful readings and marks them as such.
- Usage and Context each retry only their own failed reading. A late reply cannot replace a different chat’s readings. Info excludes detached children even when the server still records their creator.
- Link cards show the destination host alongside the title. Hover or focus to check the full URL. Copy Link has its own tab stop so neither action requires a context menu.

## Move between tabs on a phone

- The tabs' pages lie side by side, and the pill's place is the strip's scroll position: halfway between two pages, the pill is halfway between their tabs. A tap and a finger drive the same position, so pill and page never part.
- Drag sideways anywhere on a page. The page follows the finger, can be held halfway and turned around, and lands by speed and distance. Past the first and last page it gives way with resistance. The swipe selects the tab it lands on, not the one it passes.
- Tapping a tab further away slides one page: the far page comes in right beside the one it leaves, and the pages between are not shown.
- With Reduce Motion a tap fades both page and pill in place. A finger still moves the page.
- A sideways swipe on a row that has actions of its own opens those actions. Everywhere else it turns the page. Scrolling up and down and the back swipe of a pushed folder or chat are unchanged. As in every iPhone list, a finger on a list that still coasts stops it, and the next swipe turns the page.
- Each page stays loaded once it was shown and keeps its scroll position, and the small header belongs to the page that is scrolled. The pages beside the selected one load ahead. Only pages on screen poll or show a desktop.

## Storage and service

Client preferences `workspace.inspectorPresented`, `workspace.inspectorTab` and `workspace.inspectorCollapsedSections` persist. Popovers and measurements are live. Server retains subscriptions and mirrors.

Under `/v1` GET `/workspaces/{id}/{size,media,links,mirrors}`, DELETE `/workspaces/{id}/mirrors/{machine}`, GET `/machine/stats`, `/sessions/{id}/{usage-limits,context}`, `/sessions/{id}/tasks/{task}/output`. For remote jobs GET `/workspaces/{id}/exec-tasks` and `/{task}/output` beneath it. POST task `/stop` on either task collection and `/agents/{id}/archive`. GET `/plugins/events/subscriptions?sessionId=…`, DELETE by subscription ID. Refresh on `plugin.subscriptions.updated`, `navigation.changed` and session output/update events.

**Reconsider** Similar remove actions have different scope. State whether removal affects mirror files, future wakes or the agent itself.

## Parity check

Harness requires a focused chat. Hide Machine for a pending sandbox target or startup. Fall back to Info if the selected tab disappears. Developer Mode enables debug detail. Wait for both context and limits on first load, display whichever succeeded and keep old data during same-chat refresh. On a phone, scroll a tab, visit a near and a far tab, and come back to the same place. Page media by 60 and links by 100. Older servers may use the photos endpoint.

Related Swift tests include [PageMotion](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/PageMotionTests.swift), [TabPager](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/TabPagerTests.swift), [WorkspaceInspectorHarnessModel](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/WorkspaceInspectorHarnessModelTests.swift), [WorkspaceInspectorMediaModel](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/WorkspaceInspectorMediaModelTests.swift), [WorkspaceMediaRequest](../../../packages/swift/CodevisorClient/Tests/CodevisorClientTests/WorkspaceMediaRequestTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Session` — [WorkspaceInspectorView.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorView.swift), [WorkspaceInspectorPresentation.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorPresentation.swift), [WorkspaceInspectorTracker.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorTracker.swift), [WorkspaceInspectorAgentsSection.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorAgentsSection.swift), [WorkspaceInspectorTaskPopover.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorTaskPopover.swift), [WorkspaceInspectorTaskOutput.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorTaskOutput.swift), [WorkspaceInspectorAutomationPopover.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorAutomationPopover.swift), [WorkspaceInspectorMirrorsSection.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorMirrorsSection.swift), [WorkspaceInspectorHarnessView.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorHarnessView.swift), [WorkspaceInspectorMachineView.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorMachineView.swift), [WorkspaceInspectorLinksView.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorLinksView.swift), [WorkspaceInspectorMediaView.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorMediaView.swift)
- `apps/macos/Codevisor/Features/Session/ChildAgents` — [WorkspaceChildAgents.swift](../../../apps/macos/Codevisor/Features/Session/ChildAgents/WorkspaceChildAgents.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+WorkspaceMedia.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+WorkspaceMedia.swift), [CodevisorServerClient+BackgroundTasks.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+BackgroundTasks.swift), [CodevisorServerClient+Agents.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Agents.swift)

- `apps/ios/Codevisor/Features/Inspector` — [ChatInspectorScreen.swift](../../../apps/ios/Codevisor/Features/Inspector/ChatInspectorScreen.swift), [ChatInspectorTabs.swift](../../../apps/ios/Codevisor/Features/Inspector/ChatInspectorTabs.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Paging` — [TabPager.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Paging/TabPager.swift), [TabPagerView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Paging/TabPagerView.swift), [PageMotion.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Paging/PageMotion.swift), [PagePills.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Paging/PagePills.swift)

- Additional sources — [WorkspaceInspectorTab.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/WorkspaceInspectorTab.swift), [WorkspaceInspectorHarnessModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/WorkspaceInspectorHarnessModel.swift), [WorkspaceInspectorMediaModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/WorkspaceInspectorMediaModel.swift), [CodevisorServerClient+FileTransfers.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+FileTransfers.swift)

[All areas](README.md)
