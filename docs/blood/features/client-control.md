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

## Parity check

Move the active leaf between tabs while another tab closes. Return a new active leaf and updated split geometry. In splits-only mode allow split, move and resize, reject detach, new tab and reorder.

Related Swift tests include [ClientControl](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/ClientControlTests.swift), [ClientLayout](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/ClientLayoutTests.swift), [ClientLayoutFocus](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/ClientLayoutFocusTests.swift).

## Swift references

- `apps/macos/Codevisor` — [RootView+ClientControl.swift](../../../apps/macos/Codevisor/RootView+ClientControl.swift), [ClientWindowControl.swift](../../../apps/macos/Codevisor/ClientWindowControl.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [ClientControlModifier.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/ClientControlModifier.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Services` — [ClientControlConnection.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/ClientControlConnection.swift), [NativeClientContext.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/NativeClientContext.swift), [ClientLayoutMode.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/ClientLayoutMode.swift), [ClientLayoutRequest.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/ClientLayoutRequest.swift), [ClientUIAction.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/ClientUIAction.swift), [ClientPresentationCompletion.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/ClientPresentationCompletion.swift)

[All areas](README.md)

## Blood client

The socket worker handles one request at a time. It discards expired work and keeps each answer with its connection and request ID. The window applies pending navigation updates before reading commands, rejects changes under a sheet and reads the page again after the action.

The server requires GUIDs for navigation. Shared GUIDs pass through. Local tab, pane and leaf keys get workspace-scoped GUIDs and resolve against the current page snapshot. A resize must still match the path and every ordered group of leaves when the page applies it. The wire format carries no orientation or revision, so a change of orientation alone with identical ordered children is indistinguishable from the original branch.

The fixed protocol calls the desktop platform `macos` and the mobile platform `ios`. Use the host identity and the advertised actions to decide what a connected window can do.

The window thread issues each native action once. It keeps servicing ordinary input while observing the result. X11 can deliver a new size without a root-relative position when a reparenting window manager applies both at once. The adapter queries that position asynchronously. Fullscreen changes can also arrive before the restored size, so the client waits for the frame to settle. If the manager refuses the change or takes too long, the client asks for a fresh read.

On X11 the requested frame must fit the current display’s work area. Headless and Wayland windows only advertise sidebar visibility because they cannot supply the global frame this protocol requires.
