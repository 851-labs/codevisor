# Child agents and subagent viewers

## Follow delegated work

- Show the child count with singular/plural label and shared harness only when all children use it. Hide the pill for zero. Animate working while any child works. Long lists scroll. Inspect agents from the pill or inspector, open a child, navigate to parent and archive eligible agents. Report a failed archive. Keep an agent on its own machine even if the parent moves.
- Distinguish independent child chats from nested runs represented by a parent tool call. Derive family from creator links. Nest when a late creator appears. Agent-created children normally stay hidden under a known, bot or archived parent. Selecting one reveals it under the nearest visible ancestor until deselected. Orphans can be top-level. Ignore agent-created pins. Forks remain independently discoverable.
- A subagent row shows running, failed, stopped or done. Open in Split View or Open in New Tab. Reuse an existing viewer for the same parent and tool call. Automatic placement replaces a same-parent viewer in the tab or splits to the right. A foreground tab goes beside the parent. This path requires a tabbed workspace. Bot agent pages are separate.
- Read the mirrored conversation without a second composer. Include follow-ups and later runs, stream active work and keep settled material during parent refresh. Distinguish waiting for details from Agent Unavailable. Limit search for missing history to 12 detail loads and eight older pages. No dedicated shortcut. Use standard split, tab and close actions.

## State and service

Persist owner chat and tool-call IDs in the pane descriptor. Prune orphan viewers. Reopen requires parent still present. An offline mirror is limited to loaded or cached transcript. Use `/v1/sessions/{id}/transcript`, item `/details`, `session.output` and `session.updated` on the session socket. POST `/v1/agents/{id}/archive`. `navigation.changed` reconciles agent workspaces.

**Reconsider** Replacing a neighboring viewer can displace the conversation someone was comparing. Keep explicit New Tab discoverable.

The count above the composer uses each chat’s creator link. On the local connection the server’s own machine ID and an omitted creator machine both mean the local machine. A child on another machine keeps its own address. Children on the same machine count even without a pane. Repeated panes count once. Opening a child without a workspace shows its named read-only transcript. Back and Close return to the parent. A fork has its own place in the sidebar.

The count uses the sidebar’s working dots and a grouped list with titles separate from status, project and branch. Back and Forward remember the chat as well as its machine when a parent and child share a checkout. This keeps Back useful even when both were in the same workspace. The sidebar matches the creator by machine and chat, and lifts a selected grandchild to its nearest visible ancestor.

## Parity check

Start one independent child and then enough to scroll. Open the count with Space, Tab to the last child and open it. Back should restore the parent with the list closed. A fork should leave the count unchanged.

Open an active run, reload its parent and receive a follow-up. Keep one continuous conversation. Close the parent and verify stale viewers disappear.

## Left

- [ ] See a child that is still being set up and follow it into its chat when it is ready. (M) waits for client-sandboxes to expose pending agents by creator
- [ ] Tell whether a delegated run is working, failed, stopped or finished, and open it separately from an independent child chat. (M)
- [ ] Read a live run beside its parent without a second composer. Keep earlier messages through refreshes and include follow-ups and later runs in the same conversation. (L)
- [ ] Open a run in Split View or New Tab in a tabbed workspace. Reuse an existing view of that run. Otherwise open to the right or replace the same parent’s viewer, with an explicit foreground tab beside the parent. (L) waits for client-layout
- [ ] See when the viewer is still fetching details and when the agent is unavailable. Stop looking after 12 detail requests or eight older pages. Read already loaded or cached work offline. (M)
- [ ] Visit a child from the inspector, archive an eligible child from either list, see it disappear everywhere and get an explanation if archiving fails. (M)
- [ ] Keep children on their original machines when their parent moves and follow changes made in another window. (M) waits for a second scratch machine
- [ ] Keep unselected children of known, archived and bot parents out of the sidebar even when pinned. Find forks separately and open bot agents on their own pages. (M) waits for a scratch bot with an agent
- [ ] Use the usual split, tab and close commands. Restore each viewer to the right parent and run, and drop stale viewers when their parent closes or is missing on reopen. (M) waits for client-layout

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
