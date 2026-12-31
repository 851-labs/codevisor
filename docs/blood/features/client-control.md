# Agent-directed window and workspace control

## External commands users see

- An agent can read the Mac client’s current surface and target machine, active chat, workspace, selected tab and pane tree, window and sidebar state. Differentiate workspace, archived workspace, bot and Feed. Keep unrelated machines’ selections out of context.
- Navigate to workspace, tab and leaf. Prefer its selected chat as anchor then main-first available chats. Open home/New Chat with optional project, route Settings to an available section or dismiss. Reject vanished destinations, unavailable projects and sandbox machines as direct New Chat targets.
- Create tab, split on an edge, move or detach a leaf, resize a branch or reorder tabs. Enforce bot splits-only mode and read-only archive. Require distinct source and destination, matching branch children, positive fractions summing to one and each current tab ID once. Preserve focus across moves and clean up removed panes.
- Focus, minimize, restore, set frame, toggle fullscreen or set sidebar visibility. Reject invalid/offscreen frames, missing state, minimize or frame changes while fullscreen. Wait for the requested transition. On timeout ask for fresh context.
- Handle loading, onboarding incomplete, unavailable window, modal sheets in main or Settings, stale layout, unsupported commands and disconnected client. These requests have no user-facing keyboard binding. Ordinary UI equivalents live in Commands.

## State and wire

The client connects to `/v1/clients/{id}/socket`, sends identity/platform/host and responds to `context`, `navigate`, `page`, `layout` and `window`. Reconnect after loss. Requests are transient. Changes persist through ordinary layout, preferences and navigation stores. Return errors without presenting partial layout changes.

**Reconsider** A request can race manual window changes. Return an observed state after transitions and never replay a stale resize against a different tree.

## Swift references

- `apps/macos/Codevisor` — [RootView+ClientControl.swift](../../../apps/macos/Codevisor/RootView+ClientControl.swift), [ClientWindowControl.swift](../../../apps/macos/Codevisor/ClientWindowControl.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [ClientControlModifier.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/ClientControlModifier.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Services` — [ClientControlConnection.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/ClientControlConnection.swift), [NativeClientContext.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/NativeClientContext.swift), [ClientLayoutMode.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/ClientLayoutMode.swift), [ClientLayoutRequest.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/ClientLayoutRequest.swift), [ClientUIAction.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/ClientUIAction.swift), [ClientPresentationCompletion.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/ClientPresentationCompletion.swift)

[All areas](README.md)
