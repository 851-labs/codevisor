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

The window registers the same client ID and local host with each configured server. Each socket reconnects independently. Reads wait briefly for the current native query to finish. A competing edit gets a refusal so it cannot run against a later layout. The worker matches each reply by machine, connection and request ID. It discards expired work. The window applies pending navigation updates before reading commands, rejects changes under a sheet and reads the page again after the action.

The server requires GUIDs for navigation. Shared GUIDs pass through. Local tab, pane and leaf keys get workspace-scoped GUIDs and resolve against the current page snapshot. A resize must still match the path and every ordered group of leaves when the page applies it. Each socket remembers the direction of the splits it most recently reported. Rotating a branch without moving its children invalidates a resize until a fresh reply describes that layout. After a reconnect, read the layout again before resizing. The protocol carries no revision. After a new observation, an old command with identical arguments is indistinguishable from a fresh command.

Opening New Chat in a project checks the project list of the machine that received the command. This lets a person start in a workspace without first opening Home to populate the draft picker. A missing project leaves Settings and the draft alone.

Feed and Archive are pages. Swift leaves the active workspace unset on both. An archived item is absent from the editable workspace list, even when its history is visible.

The fixed protocol calls the desktop platform `macos` and the mobile platform `ios`. Use the host identity and the advertised actions to decide what a connected window can do.

The window thread issues each native action once. It keeps servicing ordinary input while observing the result. X11 can deliver a new size without a root-relative position when a reparenting window manager applies both at once. The adapter queries that position asynchronously. Fullscreen changes can also arrive before the restored size, so the client waits for the frame to settle. If the manager refuses the change or takes too long, the client asks for a fresh read.

On X11 the requested frame must fit the work area of one display, whichever that is. Headless and Wayland windows only advertise sidebar visibility because they cannot supply the global frame this protocol requires.

### Two-machine check

Use two isolated servers and pass the second data folder to `--also-server`. Each server should list one window with the same client and host IDs. Select a workspace through each server in turn. Only its server should see the active workspace. Check the selected chat, tab and split against the window. Read both contexts at once, toggle the shared sidebar from either machine, then restart with the same client profile. The last visibility choice should survive.

A project lookup may outlive its control socket. The client checks for a disconnect before posting New Chat to the window and carries the original deadline through opening and native reads. A Settings editor keeps its draft when an agent requests dismissal. Context remains available while the sheet is open.

On a scratch server, switching bots hid the previous bot's layout and returning restored both panes. Edits under Edit Bot were refused. Dragging a pane from above its neighbour to its left kept their IDs in order. Resizing with the earlier observation failed and left both halves equal. Listing clients reads the window again and replaces that observation.

The live connection reads `/v1/machines` after loading workspaces and again on reconnect. A current row with `ephemeral` identifies a sandbox. The servers also report this field on peers, so for a second configured server the client checks its current server ID against the primary server's peer rows. A name or an icon cannot establish a match. If the roster is missing, the machine remains usable.

With two scratch servers, a simulated Cloud peer on the primary server identified the second server as a sandbox. Both New Chat commands refused the change and preserved the selection. Changing only that peer's ID allowed both commands. Automatic Cloud discovery is separate from recognizing a configured server.

After quitting and reopening the Linux client in light and dark, the agent saw the same tab order, split tree and focused pane. Closing that pane returned focus to the main chat. Old pane and tab IDs failed navigation, and the previous resize and reorder requests were refused. An archived chat kept its prompt and answer, reported `archived_workspace` and refused layout changes.

### Browser host

The Mac workspace window connects to `/v1/browser-use/host/socket` on machines advertising `browser-host-v1`. Opening a channel binds it to a chat. A matching `Codevisor.connect` reports availability, visibility and focus without interrupting the person. The first page request asks for permission, showing the chat and machine. Escape denies the request. The decision lasts only for that connection to that channel.

The [router](../../../apps/client/browser_control/router.blood) and [window](../../../apps/client/window/flows/control/browser_pages.blood) look up the same online workspace chat. An approval issues `authorize_browser` before passing typed actions to `browser_control`. The [page owner](../../../apps/client/web/control.blood) includes the machine, chat, connection serial and channel. Closing the window or channel, losing the socket or removing the chat revokes access through `disconnect_browser`. Reusing the channel name creates a new serial. A late decision or reply cannot grant access or deliver results to its replacement.

The adapter handles target listing, creation, selection, attachment, detachment, closing, navigation and device metrics. Unsupported page operations return errors. Browser commands cannot quit the app. The Linux tests use a loopback socket and sample workspaces. Native browsing still needs a Mac check.

## Left

- [x] On a single Mac display, focus a hidden window, minimize, restore, move, resize and enter or leave full screen. Fresh context matched each reply. A frame request in full screen was refused and left the display frame intact. Leaving full screen restored the requested frame.
- [ ] (M) Repeat on Windows with client-windows and on a second Mac display. Check slow transitions and the intermittent Mac Move & Resize menu after leaving full screen. While that menu was open, a later context read timed out. On X11 both are done. A window manager that was stopped for a second got its answer after the real end of each change. Stopped for seven, it got a refusal after 2.5 seconds and then a right context. A frame on a second display arrived there.
