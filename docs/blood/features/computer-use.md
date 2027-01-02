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
- `packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server` — [ComputerUseControlStatusItem.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/ComputerUseControlStatusItem.swift), [ComputerUseBridge.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/ComputerUseBridge.swift), [ComputerUseHands+Observation.swift](../../../packages/swift/ComputerUse/Sources/ComputerUse/ComputerUseHands+Observation.swift), [ComputerUseHands+Windows.swift](../../../packages/swift/ComputerUse/Sources/ComputerUse/ComputerUseHands+Windows.swift), [ComputerUsePresentationState.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/ComputerUsePresentationState.swift), [ComputerUseNativeSharing.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/ComputerUseNativeSharing.swift), [ComputerUseRecordings.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/ComputerUseRecordings.swift), [ComputerUseRecordingOptions.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/ComputerUseRecordingOptions.swift), [LivePreviewConnection.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/LivePreviewConnection.swift)
- `packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/ScreenSharing` — [ComputerUseRemotePreview.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/ScreenSharing/ComputerUseRemotePreview.swift)
- `apps/macos/Codevisor/Features/Session/ComputerUse` — [ComputerUsePiPOverlay.swift](../../../apps/macos/Codevisor/Features/Session/ComputerUse/ComputerUsePiPOverlay.swift)

[All areas](README.md)

## Blood boundaries

The server routes tool calls, tracks session lifetime and publishes completed recordings. On macOS it hands native work to the authenticated local companion. The companion still owns Accessibility elements and actions, capture, recording, the cursor and the independent menu bar Stop action. Screen Recording and Accessibility are OS decisions. A missing companion must be reported as unavailable.

The live-preview socket announces which tool a chat uses. Its JPEG frames are browser frames. To see the controlled application, request the screen-sharing target `computer-use:<lowercase chat UUID>`. Require that exact target in capabilities. Never fall back to a desktop. The preview has no input or clipboard operations. Dismissal releases only the viewer. Changing chats or closing the viewer drops the old textures and invalidates queued pictures.

The live view follows Swift’s six-point edges and fourteen-point corner handles. A corner uses the larger of the horizontal and aspect-adjusted vertical changes. The card keeps its chosen area when the next frame changes shape. The surface and cursor share the desktop viewer’s source-pixel coordinates. The frame fits a 320 × 260 box by default and the card uses a 12-point inset.

### The browser of an agent

The same card shows the page that an agent has in its browser (`apps/client/computer/live/browser.blood`). One watcher for each chat follows both, and the tool that was used last shows. When that is gone, the other one comes back. So four chats still need only eight of the external picture slots.

The live-preview socket gives the state, the title and the pictures. It sends pictures only while the card shows them, and as large as the card needs them, two pixels to a point. After a minute without activity the browser rests and the card goes out of the way, with its picture. When the connection breaks off, the last picture stays, faded and with “Not connected”, until there is a new one or somebody closes it. Refresh is off meanwhile, because nothing would come. The Swift app hides the card then. Nobody can go to that page from the card, since only the agent has it.

`client.pixels` decodes the pictures: with our own decoder on Linux, ImageIO on a Mac and GDI+ on Windows.

### Permission requests

The requesting turn carries its setup history in `setupRequests`. Its live events are `question` and `question_resolved`. A later response belongs to the turn with that question ID even when a new turn has started. The optional `assistantItemId` names the continuation. Page-level `setupActivities` describe worktree, project and sandbox work.

The typed Computer Use question opens a sheet only for the selected interactive chat. The request keeps its chat and question IDs across updates. Not Now and Continue dismiss immediately. A refused answer reopens the same question with the error unless the server has already replaced or cleared it. Closing a chat also closes its request.

The native permission worker reads the operating system again after each action and when the window becomes active. While the sheet is open it also refreshes once a second. Continue requires Accessibility on the Mac running the chat. A remote request can be declined here, but the permissions on this computer cannot approve it. The sheet and retries stay with the machine and chat where the sheet opened. A person on another computer sees only Not Now because changing this computer’s permissions would not help the agent. A Screen Recording grant that first appeared during this run shows a restart action.

A request from another machine tells the person where to enable access. Opening local System Settings there would grant access on the wrong computer. On an unsupported local system the sheet explains why Continue is unavailable and leaves Not Now available.

macOS asks for more than a click. System Settings wants the password of an administrator, or Touch ID, before it lets an app into Accessibility, and again for Screen Recording. That question comes from System Settings and not from Codevisor. Our sheet says so as long as one of the two is still to be switched on. The Swift app says it only for Full Disk Access. Screen Recording counts after a restart of the app, and later macOS asks once more whether the app may "bypass the system private window picker". Questions of macOS wait behind each other, so a second Allow while one is open brings that one to the front.

Allow leaves macOS's own question alone. System Settings opens only when macOS has nothing to ask, which is so after somebody has answered once. The Swift app opens it two seconds after the question, over it.

When an agent waits for the permission longer than its call may last (two minutes by default), the question ends as "Computer Use not allowed", and the next use asks again. That is the server's doing and the same in both apps.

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

Which windows macOS has a picture of (measured on macOS 26.6): a window that others cover records like one in front, and so does one on another Space. For a minimized window or a hidden app the stream sends one frame marked `suspended` and nothing more, until the window shows again. Then the recording ends at once and says why, instead of after ten seconds. A window that is hidden in the middle keeps its last picture. Almost every app also has about five windows that nobody ever sees, such as one for each menu bar, and macOS lists them first. They are on no Space, so the list of targets leaves them out. A window that isn't on screen although its Space shows is minimized, which also holds where Codevisor has no Accessibility access to ask. `packages/swift/ComputerUse` has the targets and the movie writer for both apps.

### Stop menu

Show up to four app icons and keep one menu action per activity. The menu uses the Swift cursor shape, colors, and spacing. A recording has a separate Stop Recording action so a person can end a recording without closing the agent's chat. Closing a preview leaves that action available. Match the exact activity when a user clicks Stop, even if an app has since been replaced. A terminated app fails its active recording.

### Building the shared host

On macOS, `./b client` and `./b package` stage the same in-process CodevisorMacHost library that screen sharing uses. The store keys on the Swift sources, package manifest, builder, architecture, build profile, compiler and SDK. Samples, pictures and headless runs skip the Swift build.

The local package uses an ad hoc signature and a development bundle identifier. On a release Mac with `APPLE_CODESIGN_IDENTITY` set to the authorized Developer ID certificate, `./b package --sign` signs both native libraries and the app. It verifies the package against the Swift app's designated requirement before archiving. A signed update from the last Swift version preserved both Accessibility and Screen Recording access without another prompt.

The releases are built with Xcode 27. With Xcode 26, Swift 6.3 leaves out the type of a task-local value that is an optional closure, in optimized builds only. The first action of an agent ended the app with it, and neither the tests nor a release showed it. So such a closure is in a type of its own, as in `ComputerUseConsent`.

### One set of hands for both apps

`packages/swift/ComputerUse` reads other apps and operates them: the Accessibility tree, screenshots, clicks, keys, menus, windows, and the lock that keeps an agent off the keyboard while a person types. The Swift app uses it as a target of its own package, and our client through `CodevisorMacHost`. An agent gets the same answer from both, letter by letter, and a repair counts for both. When the Swift app goes, nothing here has to move.

The package asks one thing of its app, `ComputerUseWatcher`: may this chat still use this app, and here is the window and the place of the pointer. Everything that a person sees and decides is outside of it.

`apps/client/computer/host` is our side. It passes a request on as it came, and the Mac answers the agent by itself. Blood keeps who uses which window, the menu bar item, what a person took away, the recordings, and when an app that nobody uses or watches leaves the menu. The calls of one chat run one after the other, those of several chats at the same time.

Stop, the end of the chat and a permission that was taken away count at once, also in the middle of a long text or a drag. Keys and buttons that are down are let go.

A mouse down lifts the window of its app over all others, whoever sent the click, and nothing in the event prevents it. So the hands put the others back: first the front window of the active app, and then the rest from the back to the front, each once macOS has placed the one before. A raised window of an app in the background goes right below the front window of the active one.

macOS refuses the single picture of a full-screen window whose Space doesn't show. The first frame of a stream works, so the hands take that one then.

An agent's app believes that it is in front while a turn lasts, so menus and shortcuts work in the background. It is told otherwise when the turn or the connection ends. Nothing of this changes what the person has in front.

### The live view

The client publishes the window of each chat, `AppPreviews` in the Mac library films it once somebody watches, and not before. Another window takes the place of the old one in the same stream. Up to four viewers can watch. Somebody who watches keeps the app in the menu.

Every chat that can be seen in the window has a live view of its own, whichever of them has the keyboard: chats beside each other, and one that floats. There are up to four at once. Its place and size count for its chat. A chat that had none yet begins with the size that was chosen last, as in the Swift app.

On one's own Mac the app is host and viewer at once. An endpoint can't connect to itself, so that viewer has another one with a key of its own, which no relay knows.

It belongs to its chat and stands at the top right of it, above the composer and inside the split. It shows while there is a picture and goes with the app, with a window that is minimized, hidden or on another Space, and at once when somebody presses Stop. A click brings the app to the front on this computer. For an agent on another one it opens that machine's desktop.

Close hides it in that chat, also after a look into another one. It comes back when the agent has let go of the app and uses one anew, as in the Swift app. The agent goes on meanwhile: only Stop in the menu bar ends that. The menu has what the Swift app's has. With the keyboard, + and − change the size.

When the picture breaks off, the card stays for somebody who was watching, says why and offers Retry. It tries again by itself: after three seconds, and less and less often up to fifteen. Nobody sees a card about an app that they never saw.

### The agent pointer

The worker stores the pointer by its place in the window, so that it follows when the window moves. It goes when the turn ends, the chat ends or the agent turns to another window. The Mac panel ignores the mouse and hides with its window. Accessibility actions don't move it, as in the Swift app.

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
- [x] The whole path beside the Swift app, with a throwaway app: grant both permissions, read with a picture, press, type, see it in the live view and the menu bar. Both apps gave the agent the same answers.
- [x] Choose between two windows, minimize, restore and close one, read long text and a list of 500 rows, answer a dialog, use a pop-up menu and the menu bar. A disabled control and an old window number are refused, a control that moved is found.
- [x] Type into the second window of an app without raising it, while another app stays in front.
- [x] Click once and twice, use the right button, drag and scroll by position, each at the right place. Somebody typed 65 letters in another app meanwhile. All of them arrived, and that window stayed on top, in both apps.
- [x] Two agents with an app each: two colors and both chats' names in the menu bar. Stop one, and only that agent is refused. Quit the other app, and the item goes.
- [x] End an agent's long text in the middle, in both apps: Stop in the menu bar, archiving the chat, switching Accessibility off, quitting the app, and a cancelled call. The last letter came in the same second each time, and the agent heard why.
- [x] Click in Calculator by position with the signed app, after #3573. The clicks came while it was behind, while our window covered almost all of it, and in front: 6 × 7 = 42, 842 + 3 = 845. Its window never came over the one in front.
- [x] Take the permission away and give it back: the chat asks again on the running turn, also after a restart of the app.
- [x] Move, resize and close the live view. It goes with the app, a minimized window and Stop, and comes back with the next one.
- [x] An agent that wants the foreground is refused as soon as somebody types, and nothing is sent. An app that doesn't answer any more gives a clear message after eight seconds, and the others go on meanwhile.
- [x] With a split beside the chat, the live view stays while the keyboard is in the other one.
- [x] Record a window with 10 frames a second and at most 640 points, and a display with its own time limit. Both files have that size and length. Two targets, none, a missing one and a second recording at once are refused. When the window disappears or the chat is archived, no file stays behind. Stop Recording in the menu bar ends only the recording.
- [x] The sheet says that System Settings asks for an administrator’s password or Touch ID, until both permissions are there.
- [x] Click by position in an app behind four other windows of three apps, in full and partly covered: every window is back in its place afterwards, with the client, another app and an app beside it as the active one.
- [x] See a full-screen window from another Space, and a window behind a full-screen app.
- [x] Two chats side by side each show the app of their agent, with its pointer: [live-view-two-chats.png](screens/live-view-two-chats.png). Moving, closing or clicking one leaves the other alone.
- [x] A click on the live view brings the app to the front, above all others, and the menu calls it by its name, also after the agent went on to another app.

## Left

- [ ] (M) Watch an agent that uses an app on another computer, with its pointer, and open that desktop from the live view. Simulated answers work. The pointer isn't sent yet: the host films the window alone, in both apps.
- [ ] (S) Keep the order of the windows after a click by position when the active app has no window at all, such as the Finder after a click on the desktop. macOS then puts the others below the clicked one, in both apps.
- [x] Show a recording in the chat where the agent put it. The tool gives the agent a picture in Markdown that names the video. Tried with the practice agent: its still has a play button and its description, a click plays it, and it is there after a restart without the machine.
