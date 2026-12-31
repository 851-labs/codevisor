# Inspector, agents, tasks and automations

## Inspect the active workspace

- ⌘⌥B Show/Hide Inspector while a workspace is open. Select Info, Harness, Machine, Media, Links or Files. Keep selection visible when tab titles overflow, with fades and left/right controls. Expand sections independently. Update with workspace and session. Hide inapplicable cards.
- Info shows project, branch, worktree, size, pull request, machine, parent and children. Open PR, agent, desktop or full transcript. Show child agents, navigate to a child or archive with failure alert. Keep unavailable history distinct from no children.
- Collect main-chat and remote background tasks. Open details, follow output, Show in Chat, jump to tool or terminal, Stop with pending and failure feedback. Distinguish a finished task from an absent one. Handle long output and delayed remote status.
- Show event subscriptions and automation schedule, trigger, event, instructions and next time. Confirm Remove Automation stops future wakes. Surface failures. Mirrors list location and sync state, including load failure, up to date and sync failure. Copy Path or Remove Files.
- Harness shows account, plan, credits, reset and pace including unlimited, exhaustion and on-pace states. Show context used/free, compaction buffer, messages, input/cache/output/reasoning, tools, system prompt, memory, agents, skills and instructions. Machine shows CPU, GPU, memory, disk, connection, measuring/latency and uptime. Keep missing measurements distinct from zero.
- Page media from messages and tools, distinguish images and video duration, open previews. Page links, Copy Link, Open in Default Browser or inside workspace. Show No Media, No Links and Try Again. Treat disconnected results as stale. Disable live task operations without a host.

## Storage and service

Client preferences `workspace.inspectorPresented`, `workspace.inspectorTab` and `workspace.inspectorCollapsedSections` persist. Popovers and measurements are live. Server retains subscriptions and mirrors.

Under `/v1` GET `/workspaces/{id}/{size,media,links,mirrors}`, DELETE `/workspaces/{id}/mirrors/{machine}`, GET `/machine/stats`, `/sessions/{id}/{usage-limits,context}`, `/sessions/{id}/tasks/{task}/output`. For remote jobs GET `/workspaces/{id}/exec-tasks` and `/{task}/output` beneath it. POST task `/stop` on either task collection and `/agents/{id}/archive`. GET `/plugins/events/subscriptions?sessionId=…`, DELETE by subscription ID. Refresh on `plugin.subscriptions.updated`, `navigation.changed` and session output/update events.

**Reconsider** Similar remove actions have different scope. State whether removal affects mirror files, future wakes or the agent itself.

## Parity check

Harness requires a focused chat. Hide Machine for a pending sandbox target or startup. Fall back to Info if the selected tab disappears. Developer Mode enables debug detail. Wait for both context and limits on first load, display whichever succeeded and keep old data during same-chat refresh. Page media by 60 and links by 100. Older servers may use the photos endpoint.

Related Swift tests include [WorkspaceInspectorHarnessModel](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/WorkspaceInspectorHarnessModelTests.swift), [WorkspaceInspectorMediaModel](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/WorkspaceInspectorMediaModelTests.swift), [WorkspaceMediaRequest](../../../packages/swift/CodevisorClient/Tests/CodevisorClientTests/WorkspaceMediaRequestTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Session` — [WorkspaceInspectorView.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorView.swift), [WorkspaceInspectorPresentation.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorPresentation.swift), [WorkspaceInspectorTracker.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorTracker.swift), [WorkspaceInspectorAgentsSection.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorAgentsSection.swift), [WorkspaceInspectorTaskPopover.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorTaskPopover.swift), [WorkspaceInspectorTaskOutput.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorTaskOutput.swift), [WorkspaceInspectorAutomationPopover.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorAutomationPopover.swift), [WorkspaceInspectorMirrorsSection.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorMirrorsSection.swift), [WorkspaceInspectorHarnessView.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorHarnessView.swift), [WorkspaceInspectorMachineView.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorMachineView.swift), [WorkspaceInspectorLinksView.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorLinksView.swift), [WorkspaceInspectorMediaView.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorMediaView.swift)
- `apps/macos/Codevisor/Features/Session/ChildAgents` — [WorkspaceChildAgents.swift](../../../apps/macos/Codevisor/Features/Session/ChildAgents/WorkspaceChildAgents.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+WorkspaceMedia.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+WorkspaceMedia.swift), [CodevisorServerClient+BackgroundTasks.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+BackgroundTasks.swift), [CodevisorServerClient+Agents.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Agents.swift)

- Additional sources — [WorkspaceInspectorTab.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/WorkspaceInspectorTab.swift), [WorkspaceInspectorHarnessModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/WorkspaceInspectorHarnessModel.swift), [WorkspaceInspectorMediaModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/WorkspaceInspectorMediaModel.swift), [CodevisorServerClient+FileTransfers.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+FileTransfers.swift)

[All areas](README.md)
