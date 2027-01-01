# Apple simulator panes

## Manage and drive

- Open Simulator on a capable Mac. Choose device, display its state, show no devices with Add, unavailable with Try Again or a temporarily unshowable device. New Simulator requires name, device type and OS version. Rename, Start, Shut Down, Restart or Delete. Show pending state and confirm removal of apps and data.
- Show live device in matching frame. Route touches and keyboard input, support orientation and posture for applicable devices, TV Back and Play/Pause. Reuse a shared stream across views. Release input on visibility or connection loss. Device operations require an available host.
- Device Settings includes location presets and simulated travel, light/dark, glass appearance, color vision filters, grayscale, text size, reduce motion/transparency, contrast, borders, VoiceOver, volume and audio input/output where available. Handle unsupported settings and reload after changes.
- Simulator menu exists for a focused running device. ⇧⌘H Home/TV, ⌘K Toggle Software Keyboard, ⌘S Save Screenshot, ⌘←/→ rotate where supported. Preserve device-specific omissions and native save cancellation.

## State and service

Pane preferences retain device UDID and schema version. Host owns installed devices, apps and settings. Device selection and stream readiness can diverge after restart. GET `/v1/simulators`, `/device-type` and `/chrome` by identifier, POST `/devices`, `/devices/rename`, `/devices/action`, GET/POST `/settings`, GET `/screenshot` by UDID under that root. Live screen and input use simulator stream events.

**Reconsider** The same shortcuts invoke palette, editor or simulator commands. Keep menu state tied to actual responder and target.

## Testing a real stream

Use a disposable simulator on a development Mac with Xcode. Start the Swift Codevisor app with an isolated development server and its own data directory. Its `ComputerUseBridge.start()` enables `NativeScreenSharingBridge`, which creates a `SimulatorStreamHost` for the first simulator target. A standalone server can list devices without that bridge.

Set `DATA` to that server’s data directory and run `./b client --server-data "$DATA" --cache build/sim-cache --simulator`. Choose the booted device. The client passes the bare device UUID to `run_simulator`. It opens `simulator:<UUID>` and carries state and input on channel 8.

Rotate both ways and tap a distinct control near each edge. The display turns by the held orientation plus the display mounting. Touch points and edge names stay relative to the visible screen. The Swift host already reverses the turn in `SimulatorLiveDevice.framebufferPoint` and `edgeCode`. Applying it again in the client would move taps onto the wrong controls.

Save Screenshot asks for a destination so the person can cancel or choose where the PNG goes. This also keeps an unattended save from writing directly to the desktop.

## Parity check

Switch between a running and a stopped simulator, then hide the pane. Deliver keys to the selected simulator with its US key mapping. Avoid stale frames or focused-device commands on the stopped target.

Related Swift tests include [SimulatorKeyboard](../../../packages/swift/SimulatorPane/Tests/SimulatorPaneTests/SimulatorKeyboardTests.swift), [SimulatorScreenFeed](../../../packages/swift/SimulatorPane/Tests/SimulatorPaneTests/SimulatorScreenFeedTests.swift), [SimulatorPaneModelVisibility](../../../packages/swift/SimulatorPane/Tests/SimulatorPaneTests/SimulatorPaneModelVisibilityTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Panes` — [AppleSimulatorPane.swift](../../../apps/macos/Codevisor/Features/Panes/AppleSimulatorPane.swift), [SimulatorCommands.swift](../../../apps/macos/Codevisor/Features/Panes/SimulatorCommands.swift)
- `packages/swift/SimulatorPane/Sources/SimulatorPane` — [SimulatorPaneModel.swift](../../../packages/swift/SimulatorPane/Sources/SimulatorPane/SimulatorPaneModel.swift), [SimulatorDeviceCommandItems.swift](../../../packages/swift/SimulatorPane/Sources/SimulatorPane/SimulatorDeviceCommandItems.swift), [SimulatorManagerSheet.swift](../../../packages/swift/SimulatorPane/Sources/SimulatorPane/SimulatorManagerSheet.swift), [SimulatorDeviceControls.swift](../../../packages/swift/SimulatorPane/Sources/SimulatorPane/SimulatorDeviceControls.swift), [SimulatorSettingsView.swift](../../../packages/swift/SimulatorPane/Sources/SimulatorPane/SimulatorSettingsView.swift), [SimulatorStreams.swift](../../../packages/swift/SimulatorPane/Sources/SimulatorPane/SimulatorStreams.swift), [SimulatorScreenFeed.swift](../../../packages/swift/SimulatorPane/Sources/SimulatorPane/SimulatorScreenFeed.swift)
- `packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Simulator` — [SimulatorStreamHost.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Simulator/SimulatorStreamHost.swift), [SimulatorDeviceControl.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Simulator/SimulatorDeviceControl.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Panes` — [SimulatorPanePreferences.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Panes/SimulatorPanePreferences.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [SimulatorClienting.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/SimulatorClienting.swift)

[All areas](README.md)
