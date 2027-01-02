# Machines, connectivity and LAN

## Left

- [x] (L) Use my other machines: see them, open their chats, send and get answers through Codevisor Cloud.
- [x] (L) Connect directly over the local network when that works, go back to the Cloud when it doesn’t, and keep my chat open meanwhile. Recover after sleep or a network change.
- [x] (M) Tell starting, connecting, syncing, updating, restarting, offline and too old apart, and see what I can do about each.
- [x] (M) Keep working on one machine while another is away, slow or restarting.
- [x] (M) Review a machine whose key has changed and trust the new key. Until then nothing is sent to it.
- [x] (M) Keep the machines that the Swift app knows, without signing in or adding them again, and without seeing one twice.
- [x] (M) Turn on Connect over LAN, and learn whether the app or the server lacks the Local Network permission, with a button to the right place.
- [x] (M) See my machines in Settings: this Mac, those of my account and old direct connections, each with its name, icon, system and whether it is reachable. Show how each is connected.
- [x] (S) Refresh the list and see machines come, go and change while I look at it.
- [x] (S) Change the name and the icon of a machine, with Cancel and Save, and see the new one everywhere.
- [x] (S) Disconnect a machine after a question that says what stays on it.
- [x] (S) Understand why a machine is away: asleep or offline, blocked by a permission, too old, or with a new key. Each with the one thing that helps.
- [x] (M) Add a machine: what to install there, and how it appears.
- [x] (S) Adopt an old direct connection into my account without seeing the machine twice.
- [x] (S) Find a machine in a long list when I choose where to work.
- [x] (S) Be offered only what a machine can do, such as steering, simulators or search.
- [x] (M) Read it when two computers use one identity, because a new Mac was set up from the old one. Messages from my other devices wait visibly and reach neither of them.
- [ ] (M) Make one of them a new computer with one button. A new Mac does it by itself at its first start, and my waiting messages go out.

## Reach a machine

- Settings → Machines distinguishes This Mac, direct/retired entries being adopted and account machines. Refresh presence, identity and status. Edit name and icon, Cancel/Save, confirm Disconnect. If a machine key changes, block ordinary use pending review and Trust New Key. Keep device identity separate from display name.
- Connect over LAN permits direct paths when available. Explain denied Local Network permission for app and server individually and open System Settings. Preserve cloud relay fallback, network path changes, reconnect after wake, and fresh roster after sign-in. Avoid duplicate entries on direct-to-account adoption.
- Represent starting, connecting, syncing, ready, updating, restarting, offline, removed and update needed. Keep cached work visible when unreachable. React to per-machine capabilities and pending actions. Route a workspace’s operations to its own target, even when switching selection mid-request. Retry independently with backoff and nudge on connectivity changes.
- A single local machine works without remote peers. Long fleets appear in searchable target pickers. Update-required and unavailable rows offer attention, settings or retry according to cause. No dedicated global key.

## Why a machine doesn’t answer

- **Starting…** The server of this computer writes down each step of its start. While it goes on and a step is at most a minute old, it is starting.
- **Restarting…** A machine says over its events that it restarts, for an update or because someone asked for it. When it is gone after that, it is restarting for up to two minutes, and then offline. Pausing one agent for its own update doesn’t count.
- **Updating…** The server of this computer answers 503 while it brings its data to a new version.
- **Offline** An account machine says when it was there last. The Cloud takes about a minute to notice that one has gone, so a short restart often doesn’t show.
- **What it can do** comes from the machine. “Send Now” on a waiting message is only there for an agent that takes words while it works, as in Swift. Until the machine has said so it isn’t.

## State and wire

Client `machines` registry, per-machine navigation cache and cloud account roster survive launch. Preserve credential references, key pins and LAN preference. Reachability, direct paths and latency are live. GET `/api/machines`, change/disconnect by device ID. Local/server `/v1/health`, `/info`, `/capabilities`, `/machine/stats`, `/cloud`, POST `/cloud/connect` and `/cloud/disconnect`, PUT `/cloud/direct-paths`, GET `/cloud/local-network` (all under `/v1`). Cloud presence and direct-path events drive reconnect. Shell socket `server.features.updated`, `navigation.changed`, `update.changed` and restart events update availability.

**Reconsider** “Offline” can hide a permission block, trust change or minimum-version issue. Keep the actionable reason visible.

## Parity check

Interrupt a direct connection while another machine remains usable. Refresh the roster, recover the route and catch up each machine independently. Keep the selected workspace associated with its original host.

Related Swift tests include [MachineReconnect](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/MachineReconnectTests.swift), [MachineConnectionPresentation](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/MachineConnectionPresentationTests.swift), [MachineControllerRelayRouting](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/MachineControllerRelayRoutingTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Settings` — [MachinesSettingsView.swift](../../../apps/macos/Codevisor/Features/Settings/MachinesSettingsView.swift), [CloudMachineRowView.swift](../../../apps/macos/Codevisor/Features/Settings/CloudMachineRowView.swift), [EditMachineSheet.swift](../../../apps/macos/Codevisor/Features/Settings/EditMachineSheet.swift), [ConnectOverLANRow.swift](../../../apps/macos/Codevisor/Features/Settings/ConnectOverLANRow.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Server` — [MachineRegistry.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Server/MachineRegistry.swift), [MachineController.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Server/MachineController.swift), [MachineReconnector.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Server/MachineReconnector.swift), [MachineController+Status.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Server/MachineController+Status.swift), [MachineNavigationSync.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Server/MachineNavigationSync.swift), [MachineStatus.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Server/MachineStatus.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [MachineOfflineView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/MachineOfflineView.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore` — [LocalNetworkPermissionMonitor.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/LocalNetworkPermissionMonitor.swift)
- `packages/swift/CodevisorCloud/Sources/CodevisorCloud` — [CloudDirectPathController.swift](../../../packages/swift/CodevisorCloud/Sources/CodevisorCloud/CloudDirectPathController.swift), [CloudHubConnection.swift](../../../packages/swift/CodevisorCloud/Sources/CodevisorCloud/CloudHubConnection.swift), [CloudMachineKeyPinCache.swift](../../../packages/swift/CodevisorCloud/Sources/CodevisorCloud/CloudMachineKeyPinCache.swift), [CloudAccountClient.swift](../../../packages/swift/CodevisorCloud/Sources/CodevisorCloud/CloudAccountClient.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Status.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Status.swift)

[All areas](README.md)
