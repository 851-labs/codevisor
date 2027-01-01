# Apple simulator panes

## Verified on Mac

- [x] Stream a live iPhone simulator, type, tap and rotate with the frame. Five taps took 53–61 ms from dispatch to the first changed picture upload on the same Mac, with a median of 55 ms.
- [x] Save a live simulator screenshot at its native 1206 × 2622 resolution and verify the PNG.
- [x] Find a running iPhone by its name and model, filter by watchOS and see phones, watches and TVs in Swift’s order. Escape kept the checked phone. Choosing a stopped phone showed Start.
- [x] Create and rename a disposable iPad Air. Cancelling deletion kept it. Confirming removed its CoreSimulator data directory and returned to the updated picker.

![The running iPhone stays checked while choosing another simulator](screens/simulator-switch.png)

## Left

A check stays open until it works on a real Mac and the matching view has been compared with Swift. Live iPhone video and switching to Dark have worked on a Mac. The workspace and split pictures so far use sample devices. The new tab checks the Mac’s advertised simulator support. The Swift picker and Device Settings captures are pending. Run `./b compare simulator-device simulator-picker simulator-settings` once they are published. Linux samples show grouped settings and retain disconnected audio routes. The Linux scratch server hides Simulator. On Mac, starting the host before connecting restores Simulator in New Tab. With Blood alone the running device is listed but its stream still fails on retry. A failed video request now leaves the device controls available and reports the stream failure separately from the machine’s online state. Device Settings opens over the running screen. Closing the popover keeps queued edits until the Mac answers. Opening the searchable device menu keeps the current device selected until another is chosen.

- [ ] (S) Open Simulator in a split on a supported Mac. Verify the new tab and split pictures after the startup fix. waits for client-mac-2
- [ ] (S) Reopen a workspace on the same device, or return to the picker if it was removed. Keep my previous choice if the server refuses a switch. waits for client-mac-2
- [ ] (M) Drag, swipe from an edge and pinch with Option on iPhone. Check tapping, typing, dragging and pinching on iPad. waits for client-mac-2
- [ ] (M) Use both rotation shortcuts and check that edge swipes and taps still land correctly after a turn on an idle screen. waits for client-mac-2
- [ ] (S) Use ⇧⌘H for Home and ⌘K for the software keyboard only while a running simulator has focus. Get my editor, command palette and Save shortcuts back when I leave. waits for client-mac-2
- [ ] (S) Check both the camera and ⌘S, then cancel the save panel without creating a file. waits for client-mac-2
- [ ] (M) Start, shut down or restart a device, see progress and get a fresh picture when it is ready. Notice power changes made elsewhere. waits for client-mac-2
- [ ] (M) See the same live device in two panes. Hiding or closing one should release held keys and touches without stopping the other. Switching to a stopped device should clear the old picture. waits for client-mac-2
- [ ] (M) Recover when the Mac goes offline or a running device cannot be shown. Release held input, keep unavailable actions disabled and let me try again. waits for client-mac-2
- [ ] (L) See the actual device bezel, screen cutouts and corners at any pane size. waits for client-mac-2 for device dimensions and the Swift comparison
- [ ] (S) Press and hold the side buttons in their correct positions. waits for client-mac-2
- [ ] (M) Open Manage Simulators from the picker and add, rename or delete another device without leaving the one I am using. waits for client-mac-2
- [ ] (M) On a Mac with no devices, add the first simulator with a name, model and compatible OS. See progress and a useful error if creation or renaming fails. waits for client-mac-2
- [ ] (S) Switch between Light and Dark, adjust Liquid Glass and see the saved values when I reopen Device Settings. waits for client-mac-2
- [ ] (S) Choose a fixed location, simulate a run, bike ride or freeway drive, then stop simulated travel. waits for client-mac-2
- [ ] (S) Adjust text size, try each color vision filter and grayscale, then turn the filter off. waits for client-mac-2
- [ ] (S) Change Reduce Motion, Reduce Transparency, Increase Contrast, Show Borders and VoiceOver and see the changes on the device. waits for client-mac-2
- [ ] (M) Set volume and choose audio input and output, including the system default. Recognize a disconnected audio device in the list. waits for client-mac-2
- [ ] (S) See only supported settings. After a refused change, see the Mac’s current value and retry without losing other edits. waits for client-mac-2
- [ ] (S) Drive Apple TV with Back, TV, ⇧⌘H and Play/Pause, without phone keyboard or rotation commands. waits for client-mac-2
- [ ] (S) Scroll the Apple Watch Digital Crown with a mouse wheel or trackpad. waits for client-desktops to handle crown input in the native host, then client-mac-2
- [ ] (L) Change posture on a folding device, see the cover and inner screens fold into place and interact with the active face. waits for client-mac-2 to capture a folding simulator and its display changes
- [ ] (L) View a simulator on a Mac running Blood without needing the Swift app open. waits for client-desktops

## Manage and drive

- Open Simulator on a capable Mac. Choose device, display its state, show no devices with Add, unavailable with Try Again or a temporarily unshowable device. New Simulator requires name, device type and OS version. Rename, Start, Shut Down, Restart or Delete. Show pending state and confirm removal of apps and data.
- Show live device in matching frame. Route touches and keyboard input, support orientation and posture for applicable devices, TV Back and Play/Pause. Reuse a shared stream across views. Release input on visibility or connection loss. Device operations require an available host.
- Device Settings includes location presets and simulated travel, light/dark, glass appearance, color vision filters, grayscale, text size, reduce motion/transparency, contrast, borders, VoiceOver, volume and audio input/output where available. Handle unsupported settings and reload after changes.
- Simulator menu exists for a focused running device. ⇧⌘H Home/TV, ⌘K Toggle Software Keyboard, ⌘S Save Screenshot, ⌘←/→ rotate where supported. Preserve device-specific omissions and native save cancellation.

## State and service

Pane preferences retain device UDID and schema version. Host owns installed devices, apps and settings. Device selection and stream readiness can diverge after restart. GET `/v1/simulators`, `/device-type` and `/chrome` by identifier, POST `/devices`, `/devices/rename`, `/devices/action`, GET/POST `/settings`, GET `/screenshot` by UDID under that root. Live screen and input use simulator stream events.

Blood currently draws the measured outline and controls. The Swift artwork path composites PDF corners, edges or a nine-slice bezel and a PDF display mask. The remaining renderer needs those layers with transparent cutouts and two independently projected faces for a fold. Compare against a Mac capture without committing device assets.

**Reconsider** The same shortcuts invoke palette, editor or simulator commands. Keep menu state tied to actual responder and target.

## Testing a real stream

Use a disposable simulator on a development Mac with Xcode. Start the Swift Codevisor app with an isolated development server and its own data directory. Its `ComputerUseBridge.start()` enables `NativeScreenSharingBridge`, which creates a `SimulatorStreamHost` for the first simulator target. A standalone server can list devices without that bridge. The Blood host currently answers simulator streams with “Screen Sharing host is stopped.” A workspace pane drops held input when its machine goes offline and checks the saved device again on reconnect.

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
