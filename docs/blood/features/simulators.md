# Apple simulator panes

## Verified on Mac

- [x] Run Blood with its own Mac host and server. A live iPhone opened Safari and accepted typing with the Swift app closed.
- [x] Stream a live iPhone simulator, type, tap and rotate with the frame. Five taps took 53–61 ms from dispatch to the first changed picture upload on the same Mac, with a median of 55 ms. In the window, a touch shows after 50 to 67 ms. In the Swift app it takes 100 to 108 ms on the same Mac, with 48 touches in each. Of a page that changes with every frame, the window shows 57 frames a second with a fifth of a core. The Swift app shows 52 to 55 with half a core.
- [x] Save a live simulator screenshot at its native 1206 × 2622 resolution and verify the PNG.
- [x] Open Simulator from New Tab and Split Right on a Mac with Xcode. Searching for “sim” opened the device list in either pane.
- [x] Find a running iPhone by its name and model, filter by watchOS and see phones, watches and TVs in Swift’s order. Escape kept the checked phone. Choosing a stopped phone showed Start.
- [x] Open Manage Simulators from the device menu. Adding, renaming and deleting another iPad left the selected iPhone unchanged.
- [x] Create and rename a disposable iPad Air. Cancelling deletion kept it. Confirming removed its CoreSimulator data directory and returned to the updated picker.
- [x] Reopen the workspace on the same iPhone. Safari still showed the previous search.
- [x] Turn Safari left and right with ⌘← and ⌘→. Both pages stayed upright, taps landed and swiping from the bottom opened Home.
- [x] Toggle the keyboard with ⌘K and go Home with ⇧⌘H. In New Chat, ⌘K opened the command palette again.
- [x] Open the same save panel with the camera and ⌘S. Cancelling each left no screenshot in Documents.
- [x] Start, restart and shut down an iPhone. The pane showed progress and followed an external shutdown and boot back to Home.
- [x] Choose Apple Park, City Run, City Bicycle Ride and Freeway Drive. Returning to None stopped travel.
- [x] Reopen Device Settings after changing appearance, text size and contrast. The iPhone reported Dark, accessibility medium and increased contrast. Xcode 26 hid unsupported controls.
- [x] On Apple TV, Back returned to Settings, TV and ⇧⌘H went Home and a test app received Play/Pause. The menu omitted keyboard and rotation commands.
- [x] Drag between Home pages on an iPad, tap Safari and type. Both panes followed the same device. Closing one left Home and typing working in the other.
- [x] Switch from Safari back to the editor. ⌘S wrote the edit to disk.
- [x] Remove the selected iPad outside the app. The picker returned, and selecting a stopped phone cleared the old picture and showed Start.
- [x] On an iPhone 17 Pro, the rounded frame, cutout and buttons turned with Safari. The right button locked the phone.

![iPhone frame and side buttons](screens/simulator-phone.png)

![One iPad after a swipe in the right pane](screens/simulator-panes.png)

![Play/Pause reaching a tvOS test app](screens/simulator-tv.png)

![Location presets on a live iPhone](screens/simulator-travel.png)

![Safari and the keyboard after a right turn](screens/simulator-keyboard.png)

![The running iPhone stays checked while choosing another simulator](screens/simulator-switch.png)

## Left

A check stays open until it works on a real Mac and the matching view has been compared with Swift. Live iPhone video and switching to Dark have worked on a Mac. The new tab checks the Mac’s advertised simulator support. Compared `simulator-device`, `simulator-picker` and `simulator-settings` in light and dark. Blood has Swift’s margins, shadow, title bar and glass bar, and a searchable picker where Swift shows a native menu. Linux samples show grouped settings and retain disconnected audio routes. The Linux scratch server hides Simulator. On Mac, starting the host before connecting restores Simulator in New Tab. A failed video request now leaves the device controls available and reports the stream failure separately from the machine’s online state. Device Settings opens over the running screen. Closing the popover keeps queued edits until the Mac answers. Opening the searchable device menu keeps the current device selected until another is chosen.

- [x] (S) Keep my previous choice if the server refuses a switch. The pane says why and goes on showing the device from before.
- [x] (M) Pinch with Option on iPhone and iPad.
- [x] (M) Release held keys and touches when one of two panes closes or hides.
- [x] (M) Recover when the Mac goes offline or a running device cannot be shown. Release held input, keep unavailable actions disabled and let me try again. The pane says so within a second and shows the device again by itself once the Mac is back.
- [x] (L) Match Swift’s bezel artwork and screen masks at different pane sizes. An iPhone at two sizes and an iPad lie beside Swift without a difference, apart from the thin seams that Swift shows between the parts of a frame.
- [x] (S) Hold a side button and release it, including after dragging off it. A short press locks an iPhone, and a long one calls Siri.
- [x] (M) On a Mac with no devices, add the first simulator with a name, model and compatible OS. See progress and a useful error if creation or renaming fails. Managing, adding and renaming are sheets as in Swift, and an iPad that was made, started, renamed and deleted in them took a second for each step.
- [x] (S) Adjust Liquid Glass and see the saved value when I reopen Device Settings. Needs iOS 27 on the device.
- [x] (S) Try each color vision filter and grayscale, then turn the filter off. Needs iOS 27 on the device, which draws them itself.
- [x] (S) Change Reduce Motion, Reduce Transparency, Show Borders and VoiceOver and see the changes on the device.
- [ ] (M) Set volume and choose audio input and output, including the system default. Recognize a disconnected audio device in the list. Volume works. The rest waits for a Mac with audio devices: the ones at hand have none, so the list only has the system default.
- [x] (S) After a refused change, see the Mac’s current value and retry without losing other edits. An alert says why, also when Device Settings has closed meanwhile.
- [x] (S) Scroll the Apple Watch Digital Crown with a mouse wheel or trackpad. The watch ignores fractions of a step, so the host keeps what is left of one turn for the next.
- [x] (L) Change posture on a folding device, see the cover and inner screens fold into place and interact with the active face. An iPhone Duo with iOS 27 lies beside Swift closed, as a book and open, in every rotation.

## Manage and drive

- Open Simulator on a capable Mac. Choose device, display its state, show no devices with Add, unavailable with Try Again or a temporarily unshowable device. New Simulator requires name, device type and OS version. Rename, Start, Shut Down, Restart or Delete. Show pending state and confirm removal of apps and data.
- Show live device in matching frame. Route touches and keyboard input, support orientation and posture for applicable devices, TV Back and Play/Pause. Reuse a shared stream across views. Release input on visibility or connection loss. Device operations require an available host.
- Device Settings includes location presets and simulated travel, light/dark, glass appearance, color vision filters, grayscale, text size, reduce motion/transparency, contrast, borders, VoiceOver, volume and audio input/output where available. Handle unsupported settings and reload after changes.
- Simulator menu exists for a focused running device. ⇧⌘H Home/TV, ⌘K Toggle Software Keyboard, ⌘S Save Screenshot, ⌘←/→ rotate where supported. Preserve device-specific omissions and native save cancellation.

## State and service

Pane preferences retain device UDID and schema version. Host owns installed devices, apps and settings. Device selection and stream readiness can diverge after restart. GET `/v1/simulators`, `/device-type` and `/chrome` by identifier, POST `/devices`, `/devices/rename`, `/devices/action`, GET/POST `/settings`, GET `/screenshot` by UDID under that root. Live screen and input use simulator stream events.

The frame is Xcode's own artwork, which `/chrome` sends as PDFs. `vector_pdf` draws them with the same pixels on macOS, Linux and Windows. `client.simulators.bezels` puts a frame together from its corners and sides or from one composite, cuts the shape of the screen out of it and adds the shadow. A worker does that for the size on screen and again when a pane changes by more than a quarter of a pixel for each point. The picture of the device lies behind the frame, so its corners and the camera need no mask of their own. No artwork of Apple is in the repository: the tests draw small pages of their own.

A device that folds has two faces, the cover and the screen inside, each with a frame, a picture and a way it is built in. Only one is lit. `device/hinge.blood` has the geometry of the Swift app: two halves that lean about the hinge, and the cover on the back of the left one. `device/fold.blood` draws them with `ui.Corners.keep`, and maps a touch on a leaning half back to the flat screen. The cover and the inner screen have pictures of different shapes, so a picture goes to the face that it fits, in a texture of its own. When the other screen comes on, the Mac first sends black and half-drawn pictures. `client.simulators.Wake` holds them back, as Swift does, until the screen is lit and steady or 1.2 seconds are over. Until then a screen that hasn't shown anything yet has a blurred copy of the other one.

A simulator of the computer that the app runs on doesn't go through the network. `Video.open` says so with `is_here`. The Mac host in the app then gives each picture to the window as it is in memory, without encoding, sending and decoding it (`client.mac_host`, calls 230 to 236, and `SimulatorOwnPane`). It shares the capture with streams to other machines. Where the app can't be the host of a Mac, the same pane uses the network.

Before Xcode 27 a device with one screen has no list of displays. Both servers then take its size, corners and mask from the profile of the device.

**Reconsider** The same shortcuts invoke palette, editor or simulator commands. Keep menu state tied to actual responder and target.

## Testing a real stream

Use a disposable simulator on a development Mac with Xcode. Start `./b server --fake-agent` and set `DATA` to the path printed by `./b server --fake-agent --folder`. The Blood client starts the native Mac host. A workspace pane drops held input when its machine goes offline and checks the saved device again on reconnect.

Open a workspace simulator tab or run `./b client --server-data "$DATA" --cache build/sim-cache --simulator`. Choose the booted device. The client passes the bare device UUID to `run_simulator`. It opens `simulator:<UUID>` and carries state and input on channel 8.

Rotate both ways and tap a distinct control near each edge. The display turns by the held orientation plus the display mounting. Its picture always comes upright, and the window turns it while it draws the device. Touch points and edge names stay relative to the visible screen. The Swift host already reverses the turn in `SimulatorLiveDevice.framebufferPoint` and `edgeCode`. Applying it again in the client would move taps onto the wrong controls.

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
