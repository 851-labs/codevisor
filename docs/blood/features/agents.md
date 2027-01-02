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

A run opens on the right with one click. Use the context menu for a separate tab. The viewer follows the parent’s chat and fetches paged replies through the same body service as the transcript. Only the local layout stores the parent and call IDs, so opening a viewer does not create another session.

The child list has a named archive button on each row. On Linux, a second menu over the popover swallowed the right click. The button and the row’s context action now both open a confirmation, with Cancel focused. A refused archive restores the row and explains why. The inspector still has its context menu.

Creator links may carry a server’s persistent ID while its local connection has a shorter name. Both names must identify the same chat for a child to attach to that parent. The child keeps its own machine for visits and archiving.

A bot can move to a second machine while its agent stays where it started. The window follows the new creator in the session update and opens the agent on its original machine. Checked with two linked scratch servers by opening the same child before the move and from the new bot after the move, without restarting.

A child on a new sandbox shows from the first step of its setup, in the count above the composer and in Children, with the step in the words of Swift. It has no chat to open yet. When it has one, that takes its place in both lists. One whose setup failed says why and can be removed, and when that is refused a dialog says so. Each machine is asked for its sandboxes once when it connects, again when it says a step of a setup, and every three seconds while one goes on (`rentals/arrivals.blood`).

## Left

- [x] See a child that is still being set up and follow it into its chat when it is ready. (M)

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
