# Computer Use controls, live view and recording

## Host and observe activity

- Computer Use setup requests Accessibility and Screen Recording. Explain what the agent can read and operate. Show granted, waiting and restart-required states. Keep normal manual use available when an agent is absent.
- Support agent-directed application/window selection, observation, accessible element search, actions, typing, paste, pointer and scrolling, screenshots and window changes. Handle windows closing, foreground changes, stale elements, unavailable controls and large observation results. Associate activity with the correct session.
- Show a control status item with app icons (up to four visible), agent label and color. Menu lists controlled applications and allows stopping individual activity. Remove ended sessions and terminated apps. Distinguish the host control indicator from the viewer’s dismissible preview.
- Live view follows the controlled app. Show cursor and frames while available. Keep view-only previews free of forwarded control. Handle no active app, target change, viewer limit, old host, connection loss and host end. Offer preview placement and expansion through the live preview controls.
- Record a chosen window or display, with cursor option, frame rate, duration and size. Default maximum dimension 1920 (640–3840), duration 60 seconds (1–300), cursor included. Reject absent, ambiguous or disappeared targets. Cancel before capture or when the session closes. No global Mac recording chord here.

## Storage and service

OS owns permission decisions. Control entries, presentation, foreground arbitration and viewers last for a session. Completed recordings are files. Host uses a local Computer Use bridge for tool and close-session messages. Remote preview uses `/v1/live-preview/socket` with tool, status and frame messages. Keep recording ownership separate from workspace arrangement.

**Reconsider** Closing the small live view can leave agent activity running. Label the effect of Close separately from Stop.

## Parity check

Start two independent activities. End one, then close the other target. Remove only the ended indicator each time. A disappearing recording target reports failure and a preview must retire its last frame.

Related Swift tests include [ComputerUseLivePreviewHost](../../../packages/swift/CodevisorCoreMac/Tests/CodevisorCoreMacTests/ComputerUseLivePreviewHostTests.swift), [ComputerUseRecording](../../../packages/swift/CodevisorCoreMac/Tests/CodevisorCoreMacTests/ComputerUseRecordingTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Setup` — [ComputerUseSetupSheet.swift](../../../apps/macos/Codevisor/Features/Setup/ComputerUseSetupSheet.swift)
- `packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Permissions` — [ComputerUsePermissionsModel.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Permissions/ComputerUsePermissionsModel.swift)
- `packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server` — [ComputerUseControlStatusItem.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/ComputerUseControlStatusItem.swift), [ComputerUseBridge.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/ComputerUseBridge.swift), [ComputerUseBridge+Observation.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/ComputerUseBridge+Observation.swift), [ComputerUseBridge+Windows.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/ComputerUseBridge+Windows.swift), [ComputerUsePresentationState.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/ComputerUsePresentationState.swift), [ComputerUseNativeSharing.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/ComputerUseNativeSharing.swift), [ComputerUseRecordings.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/ComputerUseRecordings.swift), [ComputerUseRecordingOptions.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/ComputerUseRecordingOptions.swift), [LivePreviewConnection.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/LivePreviewConnection.swift)
- `packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/ScreenSharing` — [ComputerUseRemotePreview.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/ScreenSharing/ComputerUseRemotePreview.swift)
- `apps/macos/Codevisor/Features/Session/ComputerUse` — [ComputerUsePiPOverlay.swift](../../../apps/macos/Codevisor/Features/Session/ComputerUse/ComputerUsePiPOverlay.swift)

[All areas](README.md)

## Blood boundaries

The server routes tool calls, tracks session lifetime and publishes completed recordings. On macOS it hands native work to the authenticated local companion. The companion still owns Accessibility elements and actions, capture, recording, the cursor and the independent menu bar Stop action. Screen Recording and Accessibility are OS decisions. A missing companion must be reported as unavailable.

The live-preview socket announces which tool a chat uses. Its JPEG frames are browser frames. To see the controlled application, request the screen-sharing target `computer-use:<lowercase chat UUID>`. Require that exact target in capabilities. Never fall back to a desktop. The preview has no input or clipboard operations. Dismissal releases only the viewer. Changing chats or closing the viewer drops the old textures and invalidates queued pictures.

The live view follows Swift’s six-point edges and fourteen-point corner handles. A corner uses the larger of the horizontal and aspect-adjusted vertical changes. The card keeps its chosen area when the next frame changes shape. Retry reconnects to the exact app target that failed so a person need not wait for another tool announcement. The Blood card also exposes placement, sizing and expansion to the keyboard when the card has focus, so those actions do not require a pointer. The surface and cursor share the desktop viewer’s source-pixel coordinates. The frame fits a 320 × 260 box by default and the card uses a 12-point inset.

### Permission requests

The requesting turn carries its setup history in `setupRequests`. Its live events are `question` and `question_resolved`. A later response belongs to the turn with that question ID even when a new turn has started. The optional `assistantItemId` names the continuation. Page-level `setupActivities` describe worktree, project and sandbox work.

The typed Computer Use question opens a sheet only for the selected interactive chat. The request keeps its chat and question IDs across updates. Not Now and Continue dismiss immediately. A refused answer reopens the same question with the error unless the server has already replaced or cleared it. Closing a chat also closes its request.

The native permission worker reads the operating system again after each action and when the window becomes active. While the sheet is open it also refreshes once a second. Continue requires Accessibility on the Mac running the chat. A remote request can be declined here, but the permissions on this computer cannot approve it. The sheet and retries stay with the machine and chat where the sheet opened. A person on another computer sees only Not Now because changing this computer’s permissions would not help the agent. A Screen Recording grant that first appeared during this run shows a restart action.

A request from another machine tells the person where to enable access. Opening local System Settings there would grant access on the wrong computer. On an unsupported local system the sheet explains why Continue is unavailable and leaves Not Now available.

Use `./b client --samples --open review-the-palette` to try the sheet without requesting any system access. Tab from Not Now to Allow Accessibility and press Space. The sample updates the badge and enables Continue.

### Recording lifetime

Blood reserves one recording per session before asking macOS for a target. Always look up a callback by its original session and recording ID. Starting a new recording never reuses a cancelled request. Closing during preparation cancels without starting a stream. Closing during startup also asks macOS to tear down that stream.

A running capture can stop at its time limit or 100 MiB. Stopping waits for the encoder to finish. Only finished output carries a file. A late encoder callback after a failure or cancellation cannot publish a video. Keep the latest twenty records per session without deleting completed files.

### Local Mac recording worker

The Computer Use lane of the shared Mac host carries the same JSON requests as the Swift client. The worker keeps one ticket for a native stream and a separate reply ticket for each caller. Recording targets come from ScreenCaptureKit. Window filters hold the selected window across sizing, and display filters exclude protected applications. The writer only acknowledges start after the first frame. The server handles publication after the writer closes the file.

Use a dedicated Mac login with disposable windows and a fake server. Run `./b server --fake-agent` and use the printed scratch data directory for `scratch`. Use a fresh client profile.

```sh
profile=$(mktemp -d)
./b client --server-data "$scratch" --client-data "$profile/client" --cache "$profile/cache"
```

A separate profile isolates the client and the server. It does not isolate macOS permissions. Check a short window recording and a display recording with the cursor disabled. Close the window while recording and check that no attachment is returned. Disconnect during startup and verify that the recording never appears.

### Stop menu

Show up to four app icons and keep one menu action per activity. The menu uses the Swift cursor shape, colors, and spacing. A recording has a separate Stop Recording action so a person can end a recording without closing the agent's chat. Closing a preview leaves that action available. Match the exact activity when a user clicks Stop, even if an app has since been replaced. A terminated app fails its active recording.

### Building the shared host

On macOS, `./b client` and `./b package` stage the same in-process CodevisorMacHost library that screen sharing uses. The store keys on the Swift sources, package manifest, builder, architecture, build profile, compiler and SDK. Samples, pictures and headless runs skip the Swift build.

The local package uses an ad hoc signature and a development bundle identifier. On a release Mac with `APPLE_CODESIGN_IDENTITY` set to the authorized Developer ID certificate, `./b package --sign` signs both native libraries and the app. It verifies the package against the Swift app's designated requirement before archiving. A signed update from the last Swift version preserved both Accessibility and Screen Recording access without another prompt.

### App inspection

An app query first selects a single running process. Exact names, bundle IDs and paths take precedence over partial names. A fresh request for the same chat retires the previous read. The worker checks the process and window again before publishing the response, including after a screenshot. Closing a session or stopping the app while a read is pending discards late results.

The shared preview service gets the exact window ID, process ID and dimensions. Replacing the controlled app replaces that chat's preview. A recording alone never selects a preview. Disconnecting, stopping or leaving the app idle for a minute removes the control entry.

### Waiting for changes

`await_change` listens for the first Accessibility change from the chosen application. The default wait is half a second and the maximum is five seconds. An unsupported observer reports `supported: false`. A timeout on a supported observer reports `changed: false` with `supported: true`. A wait never changes the preview target.

### Input after observation

Input belongs to the connection, session, process, window and most recent observation. When present, both spellings of a window or snapshot ID must match. A stale operation fails without retrying. Pointer coordinates require a screenshot. Delivery checks window bounds, focus and sheets again. An input acknowledgement means the event was sent. Read the resulting state before inferring an effect.

Stop cancels outstanding input. If a button or key is already down the host still releases it. Foreground requests require an explanation and the target to be frontmost. This keeps focus with the person when they have moved to another app.

The agent can select a UTF-16 range, a whole field or a unique occurrence of text. A prefix and suffix can distinguish repeated words. A selection that would split a character is refused. When an element is specified for typing or pasting, the Mac first checks that the chosen control has focus. Changes to values, selection and expanded state report confirmation only after reading the same state back from Accessibility.

Pasting requires foreground delivery and plain text, with optional HTML. The Mac preserves each clipboard representation locally and restores the original contents only while it still owns the change. To check this with a disposable editor, paste over selected text and check the resulting field. Copy something else during a second paste and confirm that the newer copy survives.

### The agent pointer

Pointer positions come from matching native input events. The worker stores a position relative to the selected window and removes it when a turn ends, the session ends or the target changes. The Mac panel follows the original window across moves. It ignores mouse events and hides if the window disappears from the visible desktop.

The local preview samples a 64-pixel crop of that same pointer with its tip at the center. It maps the position into the latest decoded frame before the shared video surface fits the frame into the pane. Remote viewers never look up a cursor from the local Mac.

## Verified on Mac

- [x] Open a closed sample app by bundle ID, find its button by label and role, press it and change a field. A new read rejected both old control numbers. After quitting the app, asking for its old window left it closed.
- [x] Choose the second occurrence of a word by prefix and suffix, replace it by typing into the indexed field and append text with cursor_after. Reject a range inside an emoji and accept the whole character.
- [x] Collapse and expand an AppKit outline by row or disclosure triangle. Repeating the current setting leaves the row unchanged.
- [x] Paste into a foreground field, restore the original clipboard and preserve a newer copy made during paste.
- [x] Receive AXRowCountChanged when the outline opens and distinguish quiet intervals on the same app.
- [x] Keep existing Accessibility and Screen Recording grants when switching to the signed Mac build.
- [x] Request Accessibility and Screen Recording from Settings on Mac, grant both in System Settings and see both marked Allowed after reopening the dev app. A new ad hoc build required reselecting both entries. The signed upgrade preserved both grants.
- [x] Read a disposable app’s controls and 540 × 342 window screenshot. Type into its draft while another app stays in front.
- [x] See two labeled activities in the menu bar. Stop one, check that input to its old window is refused and keep typing in the other after reading its state.
- [x] Record a window at 540 × 342 and a display at 640 × 400 with the cursor disabled. Stop both through the provider and decode the MP4 files.

### Opening and searching an application

When the requested app is absent, the Mac supplies the installed apps from its application folders. Blood selects one match and checks its path and identifier again after launch. A named window must still exist. A missing window never starts another copy. Waiting for changes also leaves closed apps alone.

A window search accepts text, role or both and returns up to 200 matches. It reports when the time or element budget ran out. The numbers beside controls belong to that read. A press or value change uses the original Accessibility object and checks its window, identity, position and enabled state again. An accepted action still needs a fresh read to confirm the effect.

For a Mac check, quit a disposable sample app, ask for its state by bundle ID and confirm that it opens in the background. Search its window by a button label and by AXButton. Press the button by its index. Change a field by its index, then check its value with a fresh read. Retry the previous index and check that the app stays unchanged. Close the window and repeat with its old window ID. The app should stay closed. Use only a scratch profile and sample content.

## Left

- [ ] (M) Grant or decline access on the Mac being controlled, see when a restart is needed and continue after restarting. Show Set Up, Not Now and the outcome on the requesting turn. The live transcript still shows a generic question. The inline card waits for client-transcript.
- [ ] (M) Choose between several app windows and read long content and dialogs. Opening a closed app and reading a normal window passed on Mac.
- [ ] (M) Find and operate menu and dialog controls. Check disabled controls and controls that moved. Button search, presses, field values and old selections passed on Mac.
- [ ] (L) Select text, type, paste, use shortcuts, click, drag and scroll in the intended window without interrupting my work in another app. A background click can report delivery without pressing the button. The coordinate check waits for client-mac.
- [ ] (M) See who controls each app in the Mac menu bar and stop just one activity. Stopping one of two activities works. Check icons, labels and colors, then quit one app and end the other chat.
- [ ] (L) Watch the selected app and its agent cursor locally and remotely without sending input. Drop the old picture as soon as the target changes or stops. This waits for client-screen-host.
- [ ] (M) Move, resize, expand and dismiss the live view while control continues. Check the placement above a growing composer and in splits. Pane bounds wait for client-layout. Linux samples cover all four corners, resizing and expansion.
- [ ] (M) See why a preview is unavailable when no app is active, the host is old, all viewer slots are taken or the connection drops. Retry works with simulated host replies. Recovery against a real host waits for client-screen-host.
- [ ] (S) Check an app that cannot report changes and compare it with a quiet window.
- [ ] (M) Record a window or display with my chosen cursor, frame rate, duration and size. Both window and display recordings produced playable MP4 files. Check custom settings and open the completed video from the right chat.
- [ ] (M) Refuse an ambiguous or missing recording target, cancel before capture or on chat closure, and discard unfinished video if the target disappears. Check the time and file size limits.
