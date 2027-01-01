# Inspector, agents, tasks and automations

## Inspect the active workspace

- ⌘⌥B Show/Hide Inspector while a workspace is open. Select Info, Harness, Machine, Media, Links or Files. Keep selection visible when tab titles overflow, with fades and left/right controls. Expand sections independently. Update with workspace and session. Hide inapplicable cards.
- One pill marks the selected tab. It slides and stretches from tab to tab on a spring without bounce, about 0.3 seconds. The titles do not move: the part of a title under the pill is semibold and primary, the rest regular and secondary, split exactly at the pill's edge. Clicking again while it moves goes on from where it is. With Reduce Motion it does not slide.
- Info shows project, branch, worktree, size, pull request, machine, parent and children. Open PR, agent, desktop or full transcript. Show child agents, navigate to a child or archive with failure alert. Keep unavailable history distinct from no children.
- Collect main-chat and remote background tasks. Open details, follow output, Show in Chat, jump to tool or terminal, Stop with pending and failure feedback. Distinguish a finished task from an absent one. Handle long output and delayed remote status.
- Show event subscriptions and automation schedule, trigger, event, instructions and next time. Confirm Remove Automation stops future wakes. Surface failures. Mirrors list location and sync state, including load failure, up to date and sync failure. Copy Path or Remove Files.
- Harness shows account, plan, credits, reset and pace including unlimited, exhaustion and on-pace states. Show context used/free, compaction buffer, messages, input/cache/output/reasoning, tools, system prompt, memory, agents, skills and instructions. Machine shows CPU, GPU, memory, disk, connection, measuring/latency and uptime. Keep missing measurements distinct from zero.
- Page media from messages and tools, distinguish images and video duration, open previews. Page links, Copy Link, Open in Default Browser or inside workspace. Show No Media, No Links and Try Again. Treat disconnected results as stale. Disable live task operations without a host.

## Desktop interaction details

- The task button says **Stop Task** so keyboard and screen reader users can distinguish it from the composer’s **Stop**. In the sample conversation, looking up Stop by name selected the composer first. Output stays in the inspector so the conversation remains accessible. Copy Output includes lines outside the visible area.
- Harness reveals Usage and Context together on the first read. When one fails, its error and Try Again appear alongside the available measurements. Retrying keeps the successful card visible.
- The Machine card labels the time until a stats reply reaches the window **Response**. This includes scheduling and server work, so it can exceed network latency.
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
