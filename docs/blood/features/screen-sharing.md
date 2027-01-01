# Screen sharing, host and remote desktops

## Desktop lifecycle

- Open Desktop via new tab, inspector card or own window per machine. Preview before opening. Show unsupported, no desktop, missing target and local Mac exclusion. Distinguish native Mac sharing from a hosted Linux desktop. For Linux offer Set Up, Open Terminal, install Xfce/TigerVNC, start, retry and replace outdated setup. Confirm replace/remove closes running apps. Stop sharing an unmanaged desktop separately.
- Connect, wait for video and decoder, show Still connecting, live, reconnecting, retry or View Here after takeover. Distinguish busy viewer, host stopped, asleep or missing display, switched session, update needed, permission missing, network blocked, no frames and repeated drops. A stale frame cannot receive input.
- Choose display, preserve unavailable choice, switch with progress or failure banner and dismiss/hide message. View only or request Control. Map pointer, scroll, keyboard and modifier releases to the visible display. Release control on loss, expiry or switch. Toolbar sends Apps, Mission Control and Desktop system actions. Route screenshot shortcuts locally unless configured otherwise.
- Use Shared Clipboard or Send/Get manually. Handle denied, unavailable, oversized, interrupted and canceled transfers. Distinguish 64 KiB plain-text protocol from chunked transfer up to 32 MiB. Sound and volume, dynamic resolution, HDR and display support are machine-specific. Explain when resolution cannot change.
- Connection Details includes route, engine, RTT, recovery, connect time, streams, dimensions, receiving/presented frames, decode and frame-stage latency percentiles. Keep connection-only metrics empty until ready.

The Machine card checks status as soon as it opens. Preview starts only when requested, because even a view-only VNC connection may displace someone already watching. The preview has no remote input surface. Opening a second machine parks the earlier window until its viewer explicitly resumes.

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

## Linux viewer checks

The VNC worker speaks RFB 3.8 inside the machine's WebSocket. The desktop and cursor use separate textures. Only a picture with pixels counts as a frame. A change of size asks for a full update so a blank buffer never replaces the last picture. A revoked lease or withdrawn share stays stopped until the viewer acts. A lost connection retries in view-only mode to avoid sending keys to a new session.

For a live check, use a scratch server with a private TigerVNC socket, a disposable input window at pixel (130, 130) and one resizable display. Set `SCRATCH_VIEW_PORT` to the server port for the read-only check. Set `SCRATCH_VNC_PORT` only for a disposable desktop. That check takes control twice, clicks, types, sets the clipboard and changes the resolution. Run `./b test apps/client/desktops/live --live --show-output`.

The test measures key send to the first changed decoded picture. The viewer measures key input to the window turn that draws the next picture. Neither measures physical display latency. Skipped pictures are decoded updates replaced before the window draws them. RFB does not count frames the host never sent.

| Linux, view only                     | Linux, control                                            |
| ------------------------------------ | --------------------------------------------------------- |
| ![View only](screens/linux-view.png) | ![Controlling a test terminal](screens/linux-control.png) |

## Selecting a viewer

Use `./b client --desktop` for the server’s VNC desktop. For a Mac server, use `./b client --desktop --native`. Add `--display ID` to request a particular display. The client keeps the machine and display on Retry. It never falls back to another display or transport. Simulator and Computer Use targets have their own entry points.

Add `--samples` to check the toolbar and aspect fit against a test card without contacting a server. This does not exercise the native decoder or prove that a Mac is sharing.

## Returning to Linux setup

Disconnect ends the VNC session. It leaves the desktop running and returns to a status check. Open Desktop starts a fresh view-only session. This window deliberately waits for Open Desktop instead of showing the Swift starting spinner for a ready desktop. Automatically opening it here would immediately undo Disconnect.

The setup view uses the Swift pane’s 24-point inset, 12-point spacing and 380-point text width. With no workspace terminal in a dedicated window, show the administrator command and offer Copy Command and Check Again. The client never runs the administrator command on its own. Stop Sharing forgets an unmanaged desktop. Remove Desktop closes a managed one. Both actions require confirmation.

## Desktop toolbar

The native display picker and volume controls move to their own row in a narrow window. At the smallest widths a separate row keeps Fit Display and clipboard actions reachable. The pointer conversion uses the remaining picture area. A refused switch leaves the last confirmed display selected. Control–Option–Escape releases the keyboard and any drag without leaving Control mode. Switching to View Only also returns the control lease.

### Native video compatibility

A desktop host advertising `video-codecs` receives separate hardware and software decoder lists in the start request. The viewer tests a small refresh through the same parser, system decoder and RGBA conversion it will use for viewing. Only usable paths are listed. The host checks its low-delay VideoToolbox encoder before replacing the current viewer, tries HEVC first, and returns the selected codec in the grant. An older viewer sends no lists and keeps HEVC. An older host receives the original request only if the viewer can decode HEVC. Otherwise the viewer explains how to update the host or enable HEVC locally.

H.264 uses High Profile 4:2:0 for compatibility with the [Microsoft decoder](https://learn.microsoft.com/en-us/windows/win32/medfound/h-264-video-decoder). On repeated captures the encoder asks for twice the moving-picture rate up to the profile ceiling. This reduces ringing around small text. Fine colored edges still lose chroma detail compared with 4:4:4. A Linux software comparison is a proxy for this tradeoff. Check the actual Mac encoder with the Swift text fidelity benchmark.

Use the platform's VideoToolbox, Media Foundation or distribution-provided GStreamer decoder. No codec binaries are copied into the package. See [GStreamer licensing](https://gstreamer.freedesktop.org/documentation/frequently-asked-questions/licensing.html) and [FFmpeg licensing](https://www.ffmpeg.org/legal.html) for the distinction between software terms and patent coverage. The Linux probe may use the installed libav plugin. It does not redistribute FFmpeg.

### Reading Connection Details

The panel uses an opaque background so bright video cannot wash out the figures. Frames received counts complete changed pictures, including ones replaced before the window could present them. Frames skipped counts those replacements and excludes a picture waiting to be drawn. A repeated refresh with identical pixels does not count. A loss reported on an individual video stream appears under Tiles skipped because the other tiles in that picture may still arrive.

Key to picture starts with the first outstanding key press and ends when the window submits the next changed picture. This includes client work before sending input and after decoding. It cannot measure physical display scanout or prove that the key caused the change. The latest 120 completed samples give the median and p95. Capture, encode and decode report separate tile percentiles, each measured on its own machine.

### Receiving copies from a Mac

While in Control, select Receive Copies to replace local clipboard text when someone copies new text on the remote Mac. The host starts watching at its current pasteboard change count. Get Clipboard still requests the current contents. The viewer drops the subscription on release, revocation, reconnect or stop. A delayed copy cannot update the clipboard after the viewer has turned the option off.

This is the receiving direction only. Send Clipboard stays explicit so the viewer never polls or uploads potentially private local items. Only UTF-8 text is supported so far, including text from a negotiated archive up to 32 MiB. File references and images are not transferred. Live verification with a Mac belongs to client-mac.
