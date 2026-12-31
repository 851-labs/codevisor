# Machines, connectivity and LAN

## Reach a machine

- Settings → Machines distinguishes This Mac, direct/retired entries being adopted and account machines. Refresh presence, identity and status. Edit name and icon, Cancel/Save, confirm Disconnect. If a machine key changes, block ordinary use pending review and Trust New Key. Keep device identity separate from display name.
- Connect over LAN permits direct paths when available. Explain denied Local Network permission for app and server individually and open System Settings. Preserve cloud relay fallback, network path changes, reconnect after wake, and fresh roster after sign-in. Avoid duplicate entries on direct-to-account adoption.
- Represent starting, connecting, syncing, ready, updating, restarting, offline, removed and update needed. Keep cached work visible when unreachable. React to per-machine capabilities and pending actions. Route a workspace’s operations to its own target, even when switching selection mid-request. Retry independently with backoff and nudge on connectivity changes.
- A single local machine works without remote peers. Long fleets appear in searchable target pickers. Update-required and unavailable rows offer attention, settings or retry according to cause. No dedicated global key.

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
