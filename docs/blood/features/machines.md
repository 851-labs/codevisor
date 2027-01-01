# Machines, connectivity and LAN

## Left

Only the server of this computer is connected so far. The lines about the page wait for client-settings.

- [ ] (L) Use my other machines: see them, open their chats, send and get answers through Codevisor Cloud.
- [ ] (L) Connect directly over the local network when that works, go back to the Cloud when it doesn’t, and keep my chat open meanwhile.
- [ ] (M) Tell starting, connecting, syncing, updating, restarting, offline and too old apart, and see what I can do about each.
- [ ] (M) Keep working on one machine while another is away, slow or restarting.
- [ ] (M) Be warned when the key of a machine has changed, and use it again only after Trust New Key.
- [ ] (M) Keep the machines that the Swift app knows, without signing in or adding them again, and without seeing one twice.
- [ ] (M) Turn on Connect over LAN, and read whether the app or its server lacks the permission for the local network.
- [ ] (M) Open Machines in the settings with this Mac and the machines of my account, whether each is online and how it is connected.
- [ ] (S) Give a machine another name and icon.
- [ ] (S) Disconnect a machine after confirming it.
- [ ] (S) Find a machine in a long list when I choose where to work.
- [ ] (S) Be offered only what a machine can do, such as steering, simulators or search.

## Reach a machine

- Settings → Machines distinguishes This Mac, direct/retired entries being adopted and account machines. Refresh presence, identity and status. Edit name and icon, Cancel/Save, confirm Disconnect. If a machine key changes, block ordinary use pending review and Trust New Key. Keep device identity separate from display name.
- Connect over LAN permits direct paths when available. Explain denied Local Network permission for app and server individually and open System Settings. Preserve cloud relay fallback, network path changes, reconnect after wake, and fresh roster after sign-in. Avoid duplicate entries on direct-to-account adoption.
- Represent starting, connecting, syncing, ready, updating, restarting, offline, removed and update needed. Keep cached work visible when unreachable. React to per-machine capabilities and pending actions. Route a workspace’s operations to its own target, even when switching selection mid-request. Retry independently with backoff and nudge on connectivity changes.
- A single local machine works without remote peers. Long fleets appear in searchable target pickers. Update-required and unavailable rows offer attention, settings or retry according to cause. No dedicated global key.

## State and wire

Client `machines` registry, per-machine navigation cache and cloud account roster survive launch. Preserve credential references, key pins and LAN preference. Reachability, direct paths and latency are live. GET `/api/machines`, change/disconnect by device ID. Local/server `/v1/health`, `/info`, `/capabilities`, `/machine/stats`, `/cloud`, POST `/cloud/connect` and `/cloud/disconnect`, PUT `/cloud/direct-paths`, GET `/cloud/local-network` (all under `/v1`). Cloud presence and direct-path events drive reconnect. Shell socket `server.features.updated`, `navigation.changed`, `update.changed` and restart events update availability.

**Reconsider** “Offline” can hide a permission block, trust change or minimum-version issue. Keep the actionable reason visible.

## Left

- [ ] (M) See my machines in Settings: this Mac, those of my account and old direct connections, each with its name, icon, system and whether it is reachable. There is no page yet.
- [ ] (S) Refresh the list and see machines come, go and change while I look at it.
- [ ] (S) Change the name and the icon of a machine, with Cancel and Save, and see the new one everywhere.
- [ ] (S) Disconnect a machine after a question that says what stays on it.
- [ ] (S) Understand why a machine is away: asleep or offline, blocked by a permission, too old, or with a new key. Each with the one thing that helps.
- [ ] (M) Review a machine whose key has changed and trust the new key. Until then nothing is sent to it.
- [ ] (M) Turn on Connect over LAN, and learn whether the app or the server lacks the Local Network permission, with a button to the right place.
- [ ] (M) Add a machine: what to install there, and how it appears.
- [ ] (L) Reach the machines of my account from anywhere, through the relay or over the LAN, and go on after sleep or a change of network. This waits for client-foundation.
- [ ] (S) Adopt an old direct connection into my account without seeing the machine twice. This waits for client-foundation.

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
