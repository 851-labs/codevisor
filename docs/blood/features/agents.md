# Child agents and subagent viewers

## Follow delegated work

- Show the child count with singular/plural label and shared harness only when all children use it. Hide the pill for zero. Animate working while any child works. Long lists scroll. Inspect agents from the pill or inspector, open a child, navigate to parent and archive eligible agents. Report a failed archive. Keep an agent on its own machine even if the parent moves.
- Distinguish independent child chats from nested runs represented by a parent tool call. Derive family from creator links. Nest when a late creator appears. Agent-created children normally stay hidden under a known, bot or archived parent. Selecting one reveals it under the nearest visible ancestor until deselected. Orphans can be top-level. Ignore agent-created pins. Forks remain independently discoverable.
- A subagent row shows running, failed, stopped or done. Open in Split View or Open in New Tab. Reuse an existing viewer for the same parent and tool call. Automatic placement replaces a same-parent viewer in the tab or splits to the right. A foreground tab goes beside the parent. This path requires a tabbed workspace. Bot agent pages are separate.
- Read the mirrored conversation without a second composer. Include follow-ups and later runs, stream active work and keep settled material during parent refresh. Distinguish waiting for details from Agent Unavailable. Limit search for missing history to 12 detail loads and eight older pages. No dedicated shortcut. Use standard split, tab and close actions.

## State and service

Persist owner chat and tool-call IDs in the pane descriptor. Prune orphan viewers. Reopen requires parent still present. An offline mirror is limited to loaded or cached transcript. Use `/v1/sessions/{id}/transcript`, item `/details`, `session.output` and `session.updated` on the session socket. POST `/v1/agents/{id}/archive`. `navigation.changed` reconciles agent workspaces.

**Reconsider** Replacing a neighboring viewer can displace the conversation someone was comparing. Keep explicit New Tab discoverable.

## Parity check

Open an active run, reload its parent and receive a follow-up. Keep one continuous conversation. Close the parent and verify stale viewers disappear.

## Swift references

- `apps/macos/Codevisor/Features/Session/ChildAgents` — [ChildAgentsPill.swift](../../../apps/macos/Codevisor/Features/Session/ChildAgents/ChildAgentsPill.swift), [ChildAgentsPopover.swift](../../../apps/macos/Codevisor/Features/Session/ChildAgents/ChildAgentsPopover.swift), [WorkspaceChildAgents.swift](../../../apps/macos/Codevisor/Features/Session/ChildAgents/WorkspaceChildAgents.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Sidebar` — [ChildAgentsSummary.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Sidebar/ChildAgentsSummary.swift)
- `apps/macos/Codevisor/Features/Session` — [WorkspaceInspectorAgentRow.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceInspectorAgentRow.swift), [SessionContainerView+Subagents.swift](../../../apps/macos/Codevisor/Features/Session/SessionContainerView+Subagents.swift)
- `apps/macos/Codevisor/Features/Session/Views` — [SubagentPaneContentView.swift](../../../apps/macos/Codevisor/Features/Session/Views/SubagentPaneContentView.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Session` — [SubagentMirror.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SubagentMirror.swift), [SubagentThreadCollector.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SubagentThreadCollector.swift), [SubagentConversationSequence.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SubagentConversationSequence.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript` — [SubagentRow.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/SubagentRow.swift), [TranscriptWorkedSubagents.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/TranscriptWorkedSubagents.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Agents.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Agents.swift)

- Related Swift tests — [WorkspaceSubagentPaneTests.swift](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/WorkspaceSubagentPaneTests.swift), [SubagentMirrorTests.swift](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/SubagentMirrorTests.swift), [SidebarAgentChildrenTests.swift](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/SidebarAgentChildrenTests.swift), [ChildAgentsSummaryTests.swift](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/ChildAgentsSummaryTests.swift)

[All areas](README.md)
