# Screen sharing, host and remote desktops

## Verified on Mac

- [x] View a live 1280 × 800 Mac desktop on Mac with hardware HEVC. Connection Details showed 57–59 fps with the viewer and host on the same Mac.
- [x] Take control, click, type, scroll and drag a disposable window, return to View Only and verify another keystroke leaves the draft unchanged.
- [x] Send and get plain text with the manual clipboard buttons on a Mac with one shared pasteboard.
- [x] See Sharing change to Controlled on the host and end the session from Stop Sharing. The viewer stays stopped.
- [x] From View Only, request control through Apps, Mission Control and Show Desktop and see each open on the host.
- [x] Fit a Mac to the viewer and resize it with Auto Fit. The 1200 × 720 and 1100 × 700 views received 2400 × 1440 and 2200 × 1400 pictures. Disconnect restored the original display.
- [x] Reopen the viewer with the same profile. Keep the screenshot destination and Auto Fit and start in View Only.
- [x] Take over between two viewers on the same Mac. The old picture rejected input, View Here restored viewing, and the new controller typed lowercase after the previous viewer held Shift.
- [x] Read the route, engine, round trip, recovery, connection time, stream count, resolution, frame counts and timings in Connection Details. Key to picture showed a dash before input and a median and p95 after typing.
- [x] Show the missing Screen Recording message and the unavailable sound state on a Mac without audio devices.
- [x] View a Mac from a second Mac over a link of 20 ms, with hardware HEVC in full color. The first picture came after 342 ms. Small colored text differs from the pixels on the shared screen by 0.6 of 255 on average.
- [x] Click, double-click, right-click, drag and scroll there, and type with Shift and Command held. Each arrives at the point it was aimed at, in order. Keys that were still down when the viewer quit came up at once.
- [x] Type there in a real window with the system's own key events: letters, Shift, Option, dead keys, arrows and ⌘C arrive by their place on the keyboard. With Accessibility allowed ⌘Tab and ⌘Space act on the shared Mac. Without it they stay, and the viewer says how to change that. ⇧⌘3 takes its picture here. Control–Option–Escape gives the keyboard back.
- [x] Share the clipboard in both directions. Of 75 copies in a row all arrived, the middle one after 0.13 and 0.19 seconds. RTF, HTML and plain text of one copy arrive together, and so do pictures of 12 MB, byte for byte. What is marked as private never leaves. Twice a copy didn't go over, once right after the start and once after a minute of rest, and we could not make it happen again.
- [x] See one Mac in a tab and in the preview of the Machine card at the same time, over one connection.
- [x] Lose the network during control. After 14 seconds the picture goes on, and control is back a quarter of a second after the host has said that it took it.
- [x] View and control a real Mac from Linux, tried over the Atlantic with a round trip of 100 ms. Scrolling text shows 56 new pictures a second with the software decoder for HEVC, and a client without HEVC gets H.264. Letters, capitals, signs, arrows and shortcuts arrive in order from an American and a German keyboard.
- [x] Reach a shared Mac when nothing direct gets through, over the relays of Codevisor Cloud and encrypted from end to end. The relay lets a signed-in client in by the key that the cloud knows.

## When a desktop connects

A Desktop tab connects by itself as soon as a person sees it, also after a restart, and asks for control with the first picture, as in Swift. Somebody who chooses View Only on a machine only looks there from then on, until they press Control again. A tab that nobody looks at never starts a picture: not the restored workspace, not a tab behind another one, and not a window behind another app's. Out of sight it gives control back at once, and after 60 seconds the connection. Both return when it is seen again. After somebody closed the connection, on either side, or another device took it, no tab for that machine connects by itself until the app ends or the person presses the button. A network that failed doesn't count as that.

Who has control: a Mac shows itself to one viewer at a time. A second one reads “In use on …” with View Here, which takes it over. A Linux desktop has many viewers, and control goes to the one that asked last. The one that lost it keeps the picture and reads “… took control.” Swift asks again up to three times a minute then, so that two people fight over the keyboard. Ours leaves it to whoever took it. What an agent does on a machine is not a viewer, and nobody asks it.

## Left

- [x] (M) Match Swift’s pictures for a running Linux desktop opened from New Tab and in a split, including when I come back from another tab. The room beside the picture has the color of the page, and the name of the machine stands over it.
- [x] (M) Match Swift’s live remote preview in the Machine card and the separate viewer window in light and dark.
- [x] (M) Check the messages on a missing or unsupported machine, one that is offline, a Linux machine without a desktop and this Mac itself. All of them are in `--world desktops` of the samples, the Linux one with `--host unreachable`. A machine that misses one question about its abilities keeps the ones it had.
- [ ] (L) View a real Mac from Windows. Check the first picture, cursor position, sharp text and smooth updates with HEVC and H.264. Explain what an older Mac needs if I cannot decode HEVC. From Linux and a Mac it works. waits for client-windows
- [x] (M) Take control of a Mac, click, drag, scroll, type and release keys without leaving keys or buttons held when I switch displays, lose control or return to View Only. A held button went up with the press on View Only, and when the display menu opened.
- [x] (M) Select a Mac display, see progress, dismiss a failed switch and keep my preferred display when it is unplugged. Restore the right display in each pane. Checked with a virtual second display that disappeared while it was shown: the main display came back by itself, and a new viewer opened the chosen one again.
- [x] (M) Hear the Mac, mute it and restore the right volume next time without interrupting video. Measured at what the viewing Mac plays: a tone arrives at its full and at half volume, and not at all when muted.
- [ ] (M) View two different Macs side by side. Every desktop has a connection of its own now, which the tests cover. Live check waits for a third Mac
- [x] (S) Check remembered display and volume choices after reopening a real Mac session.
- [ ] (S) From Mac and Windows, check that only new public text reaches a focused Linux desktop and that sharing stops when I release control. waits for client-mac and client-windows
- [x] Send and get text by hand between separate machines. Tried between Linux and a Mac in both directions, also with 900 KB.
- [ ] (S) Look at the words for a clipboard that is denied or unavailable. Seen with a real Mac: canceled, timed out while the other Mac stood still, and more than 32 MB. Who asked for one always hears how it ended, also when the connection drops meanwhile. Copies of a shared clipboard say nothing, as nobody waits for them. A Mac that only takes 64 KiB of text can’t be met: every released one with the video connection that this viewer needs takes the large clipboard too.
- [x] (S) Look at the words for a Mac that refuses a size, in its settings and as a notice. A normal Mac never refuses one, only a macOS that can’t make a virtual display. `--host fixed-size` shows the words in the samples.
- [ ] (S) Check changed screenshot shortcuts on a Mac, and the ones of Windows. waits for client-windows
- [x] (M) Set up Xfce and TigerVNC on a clean Linux machine, retry a failed step, start the desktop and open it. Tried on a fresh Ubuntu 24.04 whose package manager failed at first: after Try Again it took 25 seconds to install and the desktop opened.
- [x] See why a connection is slow or failed, each with the right button: still connecting, unreachable, in use elsewhere, taken over, stopped on the other Mac, no permission to record the screen, a sleeping display and no picture. All of them seen with a real Mac.
- [x] (S) Look at the words for a changed session, a host that needs an update and a blocked network. Seen with made-up ones in light and dark, which is enough (`--host switched`, `outdated` and `blocked`).
- [x] (M) Reconnect to a Mac after a network loss without typing into a stale picture. Stay disconnected after the host stops sharing or withdraws access. Tried on a line that stood still for up to 20 seconds again and again: what was typed meanwhile never arrived late.
- [x] (M) See who is viewing this Mac, which display they see and whether they control it. Stop sharing from the menu bar even if the viewer stops responding.
- [x] (M) Share this Mac only with the approved session. Refuse an invalid request before capture and let only one viewer control it.
- [x] (M) Replace an outdated Linux desktop after seeing which programs close. Cancel leaves it and its terminal alone. Replace asks once, removes it and starts the new one.
- [x] (M) Take over a Mac while another viewer switches displays. Release the first viewer’s input, explain the takeover and update the host indicator.
- [ ] (M) Share a Retina display, follow attached displays and recover if capture stalls. Check the cursor and sound after recovery. A temporary display at the size of the window works: after the viewer was killed it was gone in 24 seconds and the Mac had its own size again.
- [x] (M) After a stop, crash or replacement, release held input, stop sound and capture, remove temporary displays and let the Mac sleep again. A viewer was killed while it held the mouse button: that was let go after 3 seconds and everything else after 22.

## Desktop lifecycle

- Open Desktop via new tab, inspector card or own window per machine. Preview before opening. Show unsupported, no desktop, missing target and local Mac exclusion. Distinguish native Mac sharing from a hosted Linux desktop. For Linux offer Set Up, Open Terminal, install Xfce/TigerVNC, start, retry and replace outdated setup. Confirm replace/remove closes running apps. Stop sharing an unmanaged desktop separately.
- Connect, wait for video and decoder, show Still connecting, live, reconnecting, retry or View Here after takeover. Distinguish busy viewer, host stopped, asleep or missing display, switched session, update needed, permission missing, network blocked, no frames and repeated drops. A stale frame cannot receive input.
- Choose display, preserve unavailable choice, switch with progress or failure banner and dismiss/hide message. View only or request Control. Map pointer, scroll, keyboard and modifier releases to the visible display. Release control on loss, expiry or switch. Toolbar sends Apps, Mission Control and Desktop system actions. Route screenshot shortcuts locally unless configured otherwise.
- Use Shared Clipboard or Send/Get manually. Handle denied, unavailable, oversized, interrupted and canceled transfers. Distinguish 64 KiB plain-text protocol from chunked transfer up to 32 MiB. Sound and volume, dynamic resolution, HDR and display support are machine-specific. Explain when resolution cannot change.
- Connection Details includes route, engine, RTT, recovery, connect time, streams, dimensions, receiving/presented frames, decode and frame-stage latency percentiles. Keep connection-only metrics empty until ready.

The Machine card shows Desktop above Stats only when the server offers sharing or Linux setup. It omits Desktop on the local Mac, matching the light and dark Machine reference. The server platform and features determine whether a pane offers Linux setup, VNC or a Mac display. A missing setup endpoint never implies a Mac.

On a scratch Linux server the preview opened in a tab or its own window in both appearances. Clicking the preview left the remote pointer in place. Opening the same window again kept its window identity and connection. The Machine card checks Linux setup status as soon as it opens. Preview starts only when requested, because even a view-only VNC connection may displace someone already watching. The preview has no remote input surface. Each Linux desktop window has its own VNC connection. With two scratch servers open together, typing reached only the selected machine. When one server stopped, the other window kept accepting input. Retry restored the stopped connection. Closing one window left the other connected.

After a full restart the first Linux machine requested Control again and followed the window size. The second stayed in View Only at its original resolution. The preview uses the last picture’s aspect ratio between 1:1 and 2:1, with a 16:10 default. Connection Details shows the previous successful connection time in UTC. The client stores dimensions and choices locally. It never saves screen pixels, clipboard contents or a control grant.

## Share this Mac

Indicate Screen Sharing active, display and viewer, control state and Stop Sharing in menu bar. Validate requesting session before capture, arbitrate ownership, follow attached displays, support virtual display sizing and Retina, cursor and audio streams. Recover stalled capture and relinquish input, sleep assertions and temporary displays on end. No global viewer chord.

### Plan for the Blood app

Keep a small native Swift service on the sharing Mac. Blood owns the session state, the selected display and the per-machine choices. The service owns the macOS permissions, capture, encoding and input. This keeps the existing system permission identity and lets the service release a pressed key or stop sharing even if the Blood window disappears.

1. Extract the host side of `ScreenSharingHostService` and the v2 host link behind a local, versioned interface. Blood asks for the available displays and capabilities, starts a named session, changes its display or control lease, and ends it. Each event carries the session identity. Ignore events for an ended session. Keep the existing authenticated media transport and avoid copying video through the window process.
2. Before capture, the service validates the requesting session with the existing host proof and ownership checks. Report permission failures to Blood. Keep the native menu bar indicator with the current viewer, display, control state and Stop Sharing. Stopping there ends the session even if Blood is unresponsive.
3. Reuse ScreenCaptureKit, the v2 tile encoders and the separate cursor and Opus streams. Follow display changes and own virtual displays, Retina sizing and sleep assertions in Swift. Only the current control lease may inject events. Release held input on revocation, switching and loss of the controlling peer.
4. Keep capture stall detection and restart in Swift. On stop, service disconnect or session replacement, cancel pending capture work, revoke input, stop audio and video, release sleep assertions and remove temporary displays. Report a terminal reason to Blood. A viewer must never retry an intentional stop.
5. Exercise the bridge with a fake host first. On an authorized test Mac verify refusal before capture, competing viewers, display removal, a capture stall, loss of the Blood process and menu bar stop. Check that the indicator and temporary resources disappear in each terminal case.

## Storage and service

User defaults `screenSharing.*` per machine remember display, picture size, last connection, view-only, shared clipboard, local screenshots, sound and volume (on/full), HDR and dynamic resolution (off initially). Pane also stores preferred display. Control grants are live.

GET `/v1/desktop`, POST suffixes `/packages`, `/replace-old`, `/start` with optional replace, DELETE with optional unshare. POST `/v1/screen-sharing`, VNC `/v1/screen-sharing/vnc/socket` or native negotiated channels. Process opened, sharing, notices, display switches, video, audio, cursor, clipboard, control and termination independently.

**Reconsider** A generic reconnect loop after host refusal hides an intentional stop. Distinguish retryable loss from revoked access.

## Parity check

Take over from a second viewer during a display switch. Preserve a clear failure reason on the first, release held inputs and update the host indicator. Test removal of a managed desktop separately from unsharing an existing one.

Related Swift tests include [ScreenSharingConnectionRecovery](../../../packages/swift/ScreenSharingConnection/Tests/ScreenSharingConnectionTests/ScreenSharingConnectionRecoveryTests.swift), [ScreenSharingHostOwnership](../../../packages/swift/CodevisorCoreMac/Tests/CodevisorCoreMacTests/ScreenSharingHostOwnershipTests.swift), [MachineDesktopSetup](../../../packages/swift/CodevisorCoreMac/Tests/CodevisorCoreMacTests/MachineDesktopSetupTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Panes` — [ScreenSharingPane.swift](../../../apps/macos/Codevisor/Features/Panes/ScreenSharingPane.swift), [ScreenSharingToolbar.swift](../../../apps/macos/Codevisor/Features/Panes/ScreenSharingToolbar.swift), [ScreenSharingDetailsPopover.swift](../../../apps/macos/Codevisor/Features/Panes/ScreenSharingDetailsPopover.swift)
- `packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/ScreenSharing` — [ScreenSharingMachineSettingsSheet.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/ScreenSharing/ScreenSharingMachineSettingsSheet.swift), [ScreenSharingHostService.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/ScreenSharing/ScreenSharingHostService.swift), [ScreenSharingHostIndicator.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/ScreenSharing/ScreenSharingHostIndicator.swift), [ScreenSharingHostClipboard.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/ScreenSharing/ScreenSharingHostClipboard.swift), [ScreenSharingHostVirtualDisplay.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/ScreenSharing/ScreenSharingHostVirtualDisplay.swift), [ScreenSharingHostService+Proof.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/ScreenSharing/ScreenSharingHostService+Proof.swift), [ScreenSharingDesktopControl.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/ScreenSharing/ScreenSharingDesktopControl.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Panes` — [ScreenSharingMachinePreferences.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Panes/ScreenSharingMachinePreferences.swift)
- `packages/swift/ScreenSharingPane/Sources/ScreenSharingPane` — [ScreenSharingPaneModel.swift](../../../packages/swift/ScreenSharingPane/Sources/ScreenSharingPane/ScreenSharingPaneModel.swift)
- `packages/swift/ScreenSharingConnection/Sources/ScreenSharingConnection` — [ScreenSharingConnectionStateMachine.swift](../../../packages/swift/ScreenSharingConnection/Sources/ScreenSharingConnection/ScreenSharingConnectionStateMachine.swift), [ScreenSharingFailureReason.swift](../../../packages/swift/ScreenSharingConnection/Sources/ScreenSharingConnection/ScreenSharingFailureReason.swift), [ScreenSharingDisplaySwitcher.swift](../../../packages/swift/ScreenSharingConnection/Sources/ScreenSharingConnection/ScreenSharingDisplaySwitcher.swift), [ScreenSharingVNCTransport.swift](../../../packages/swift/ScreenSharingConnection/Sources/ScreenSharingConnection/ScreenSharingVNCTransport.swift)
- `apps/macos/Codevisor/Features/Session/MachineDesktop` — [MachineDesktopWindows.swift](../../../apps/macos/Codevisor/Features/Session/MachineDesktop/MachineDesktopWindows.swift), [MachineDesktopMenu.swift](../../../apps/macos/Codevisor/Features/Session/MachineDesktop/MachineDesktopMenu.swift)
- `packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/MachineDesktop` — [MachineDesktopSetup.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/MachineDesktop/MachineDesktopSetup.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Desktop.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Desktop.swift)

[All areas](README.md)

## Measured beside the Swift app

`CodevisorBench` (`apps/screen-sharing-bench`) has the host and the viewer of the Swift app. Its scene of scrolling text ran on a virtual display of 2560 × 1440, and its observer read what reached the real display, with the Swift pair and with ours on the same virtual Mac with 7 cores, while nothing else ran.

|                                    | Swift app, 2 runs | This client, 4 runs |
| ---------------------------------- | ----------------- | ------------------- |
| New pictures a second, of 60       | 47, 47            | 60, 60, 60, 60      |
| Age of a picture, median and worst | 83 and 100 ms     | 83 and 100 ms       |
| Longest gap                        | 33 ms             | 33 ms               |
| CPU of the host, of one core       | 15, 19 %          | 32 to 40 %          |
| CPU of the viewer, of one core     | 15, 18 %          | 39 to 50 %          |

Sound runs along here and not in the benchmark. In a sample of our viewer the network took 13 % of a core, decoding about 7 % and the window 5 %. One thread for the network instead of two made no clear difference. With other builds on the same cores the Swift app fell to 34 to 43 new pictures and ours to 40 to 59.

Between two Macs with a round trip of 20 ms the shortest way from a key or click to its picture was 71 ms in the Swift app and 74 ms here. The line between them stood still too often for a median of both.

On one rented Mac whose disk hardly answered, a host that macOS had allowed to record the screen was told that it may not, until it was started anew. Starting it while the Mac is locked wasn't the reason: a program that did so was allowed at once.

A full-screen scene alone on a display of a virtual Mac can't be captured, also not by macOS itself (`screencapture` says "could not create image from display"). Any small window over it helps.

## Linux viewer checks

The VNC worker speaks RFB 3.8 inside the machine's WebSocket. The desktop and cursor use separate textures. Only a picture with pixels counts as a frame. A change of size asks for a full update so a blank buffer never replaces the last picture. A revoked lease or withdrawn share stays stopped until the viewer acts. A lost connection retries in view-only mode to avoid sending keys to a new session.

For a live check, use a scratch server with a private TigerVNC socket, a disposable input window at pixel (130, 130) and one resizable display. Set `SCRATCH_VIEW_PORT` to the server port for the read-only check. Set `SCRATCH_VNC_PORT` only for a disposable desktop. That check takes control twice, clicks, types, sets the clipboard and changes the resolution. Run `./b test apps/client/desktops/live --live --show-output`.

The test measures key send to the first changed decoded picture. The viewer measures key input to the window turn that draws the next picture. Neither measures physical display latency. Skipped pictures are decoded updates replaced before the window draws them. RFB does not count frames the host never sent.

| Linux, view only                     | Linux, control                                            |
| ------------------------------------ | --------------------------------------------------------- |
| ![View only](screens/linux-view.png) | ![Controlling a test terminal](screens/linux-control.png) |

### Linux connection and clipboard checks

Use a private VNC socket and two viewers with separate profiles. Break the socket twice during a control session. The reconnect view shows progress and the attempt number, then a fresh frame, and only after it control again. Request control on both viewers in turn. The displaced viewer offers View Here. Stop sharing on the host while the other viewer is connected. It offers Connect and stays stopped until asked. No previous picture, cursor or clipboard text should survive these transitions.

The status pane follows Swift’s 24-point inset, 12-point spacing and 380-point text width. It keeps Cancel while waiting and Desktop Setup on Linux errors so a user can back out or repair the host without closing the window.

On Linux, choose Control to exchange new plain text copies up to 64 KiB with the focused desktop. Use Shared Clipboard is on, as in the Swift app, until you turn it off for the machine. Sharing starts with the next copy, so taking control never sends what was already on the clipboard. Returning to the window takes a new baseline. Hiding the tab, losing control or reconnecting cancels the subscription. Explicit Send and Get still work separately.

On two isolated X11 displays with TigerVNC we checked both directions, release, loss and return of focus, and reopening the client. A concealed selection exposed only its list of formats to the viewer. Neither the text nor a request for it crossed to the remote machine. The Linux native tests also reject transient, automatically generated, password manager and file markers. Automatic sharing stays off without a reliable clipboard change signal.

For manual clipboard checks, run the viewer and the remote X11 desktop on separate disposable displays. With Control granted, copy text on the viewer and choose Send Clipboard. Read the remote CLIPBOARD selection with `xclip -selection clipboard -out`. Change it on the remote display, choose Get Clipboard and check the local selection for the new value. Use the windowed client so the test reads both real selections.

### Switching tabs

New Tab and splits were checked against a running scratch Linux desktop. Switch to a new tab while controlling the desktop, then come back. The same connection stays open for a minute, and the desktop takes control again. Keeping the connection avoids taking over another viewer on return. Releasing control meanwhile keeps a hidden tab from holding keys or a mouse button while I type elsewhere. A hidden picture does not count as presented. Closing the pane releases the stream. Another workspace in front counts as hidden.

## Trying it with two Macs

Two Macs that can't reach each other directly still work for a trial if something carries the server's port and the video's UDP port between them. Open a window on the shared Mac that writes down each event with its key code, click count, modifiers and place, and compare that with what was done on the other one. A `--script` without a window clicks, drags, scrolls and types, but it has no key codes: only a real keyboard in a real window proves `View.raw_keys`. For sharpness, compare a picture of the viewer at the size of the shared screen with a screenshot taken there.

### One connection for each machine

Each machine has one connection to its desktop, and every view of it shows the same picture: a tab, a window of its own and the preview in the Machine card (`apps/client/desktop/desk`). One view at a time has control. Taking it in another view goes by way of the host, which lets go of every key and button in between. Only a tab or a window is heard, a preview is silent.

![One Mac in a tab and in the preview of the Machine card](screens/mac-tab-and-preview.png)

A desktop that nothing shows stays connected for a minute, so coming back to a tab shows the picture at once and takes control again if you had it. After the last view has closed it ends within two seconds. When the network was away the viewer reconnects by itself, with five tries in fifteen seconds and then quietly after 15, 30, 60, 120 and 300 seconds, or as soon as the machine answers the rest of the app. Meanwhile it says why it failed. What the other side decided, such as Stop Sharing or a takeover, waits for you. A host that hears nothing for three seconds takes control back. The viewer asks for it again, at most three times a minute.

### The shortcuts of macOS

While you control a Mac from a Mac, ⌘Tab, ⌘Space and every other shortcut go there, once you have allowed Codevisor in System Settings under Accessibility. Without that macOS keeps them, and the viewer says so when control begins. The shortcuts for screenshots stay here as long as the settings of the desktop say so, also when you changed them in System Settings. After one of them Space, Return and Escape stay here too, for the panel that it opens, until you click the picture again. Press Control–Option–Escape to get the keyboard back.

The engine does this with an event tap (`packages/blood/ui/mac/key_tap_mac.inc`). It runs only while a view with `View.raw_keys` has the keyboard of the key window.

## Selecting a viewer

Use `./b client --desktop` for the server’s VNC desktop. For a Mac server, use `./b client --desktop --native`. Add `--display ID` to request a particular display. The client keeps the machine and display on Retry. It never falls back to another display or transport. Simulator and Computer Use targets have their own entry points.

Add `--samples` to check the toolbar and aspect fit against a test card without contacting a server. This does not exercise the native decoder or prove that a Mac is sharing.

## Returning to Linux setup

The client tests and server fixtures cover installation, recovery and replacement. The live VNC checks used an already running desktop. To verify installation, start with a clean Linux guest that has its own package manager and service manager. Keep a snapshot before setup. Interrupt a step, retry from the terminal and open the desktop. For replacement, start with a legacy root desktop and an active terminal. Cancel once and check that the terminal still runs. Confirm the second time and check that the old session closes and the replacement runs as the intended user.

Disconnect ends the VNC session. It leaves the desktop running and returns to a status check. Open Desktop asks for control, unless you chose View Only there. A preview stays in View Only. An automatic reconnect takes control again if you had it. This window deliberately waits for Open Desktop instead of showing the Swift starting spinner for a ready desktop. Automatically opening it here would immediately undo Disconnect.

The setup view uses the Swift pane’s 24-point inset, 12-point spacing and 380-point text width. With no workspace terminal in a dedicated window, show the administrator command and offer Copy Command and Check Again. The client never runs the administrator command on its own. Stop Sharing forgets an unmanaged desktop. Remove Desktop closes a managed one. Both actions require confirmation.

After confirmation, check the display and ownership again. If either changed, show the current desktop so an earlier Stop Sharing cannot authorize Remove Desktop. A busy host returns to inspection when ready.

After a failed installation or start, Try Again first asks what is still missing. It resumes setup without repeating a completed installation. A refused removal only refreshes status and needs fresh confirmation. Keep the installation label visible while polling so the user knows which step is running.

Check these actions on separate disposable sessions. Run a terminal that updates a counter once a second. Cancel first and check the same terminal keeps counting. Confirm Stop Sharing on an externally started TigerVNC session and verify the server forgets it while the socket and terminal survive. Confirm Remove Desktop on a Codevisor-managed Xfce session and verify the socket disappears, the terminal exits and a second viewer reports that sharing stopped.

## Desktop toolbar

The controls are in one line, arranged as in the Swift app: View and Control, the keys of the other Mac, then its display, the clipboard, the details and the settings. They are in the toolbar of the window when the desktop is alone in its tab, and in a bar over the picture otherwise. In a narrow window the keys go first, as their shortcuts work too, and then the display. The sound, the size and the screenshots are in the settings. A refused switch leaves the last confirmed display selected. Control–Option–Escape releases the keyboard and any drag without leaving Control mode. Switching to View Only also returns the control lease.

![Connection Details in the Swift app, and in this one](screens/mac-toolbar.png)

### Native video compatibility

A desktop host advertising `video-codecs` receives separate hardware and software decoder lists in the start request. The viewer tests a small refresh through the same parser and system decoder it will use for viewing, once while it runs. Only usable paths are listed. It also says whether it decodes HEVC 4:4:4. The host then sends the full color of each pixel while the link is fast enough, as the Swift app does, and 4:2:0 on a slow one. The host checks its low-delay VideoToolbox encoder before replacing the current viewer, tries HEVC first, and returns the selected codec in the grant. An older viewer sends no lists and keeps HEVC. An older host receives the original request only if the viewer can decode HEVC. Otherwise the viewer explains how to update the host or enable HEVC locally.

![The pixels of a shared screen, and the viewer with 4:2:0 and with 4:4:4](screens/mac-full-color.png)

H.264 uses High Profile 4:2:0 for compatibility with the [Microsoft decoder](https://learn.microsoft.com/en-us/windows/win32/medfound/h-264-video-decoder). On repeated captures the encoder asks for twice the moving-picture rate up to the profile ceiling. This reduces ringing around small text. Fine colored edges still lose chroma detail compared with 4:4:4. A Linux software comparison is a proxy for this tradeoff. Check the actual Mac encoder with the Swift text fidelity benchmark.

Use the platform's VideoToolbox, Media Foundation or distribution-provided GStreamer decoder. No codec binaries are copied into the package. See [GStreamer licensing](https://gstreamer.freedesktop.org/documentation/frequently-asked-questions/licensing.html) and [FFmpeg licensing](https://www.ffmpeg.org/legal.html) for the distinction between software terms and patent coverage. The Linux probe may use the installed libav plugin. It does not redistribute FFmpeg.

There is no switch for HDR. The Swift app has none with this engine either, as its stream says to the host that it can't show HDR.

### Reading Connection Details

The panel uses an opaque background so bright video cannot wash out the figures. Frames received counts complete changed pictures, including ones replaced before the window could present them. Frames skipped counts those replacements and excludes a picture waiting to be drawn. A repeated refresh with identical pixels does not count. A loss reported on an individual video stream appears under Tiles skipped because the other tiles in that picture may still arrive.

Key to picture starts with the first outstanding key press and ends when the window submits the next changed picture. This includes client work before sending input and after decoding. It cannot measure physical display scanout or prove that the key caused the change. The latest 120 completed samples give the median and p95. Capture, encode and decode report separate tile percentiles, each measured on its own machine.

### Sharing the clipboard with a Mac

While you control a Mac, its clipboard and yours are the same, unless you turn off Use Shared Clipboard for that machine. What is on your clipboard when you take control goes over, also when you copied it in another app. Every copy goes over in all its forms, such as formatted text and pictures, up to 32 MB. References to files stay behind, and so does everything that a password manager or a macro marks as private. Nothing is sent while the window doesn't have the keyboard, and nobody is told about each copy. With sharing off, Send Clipboard and Get Clipboard move one copy and say how it went.

The window reads and writes the pasteboard through the Swift library of the host, in the same archive that the two Swift apps exchange. Where the library is missing, as on Linux and Windows, only text goes over. An older host takes text up to 64 KiB. A copy that is made while another one is under way waits, and only the newest one follows. The viewer drops the subscription on release, revocation, reconnect or stop, and a copy that arrives after that is thrown away.
