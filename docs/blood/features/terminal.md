# Terminal and shell continuity

## Left

- [x] (S) On macOS, Vim saved 한글 after a pause through a heartbeat at 한ㄱ. Japanese live conversion saved 日本語 and Simplified Chinese Pinyin saved 你好. Checked the bytes from the shell and confirmed all three in one unsent chat draft.
- [ ] (S) Check the first Japanese candidate selection on a fresh Mac profile. Once, Space, Down and Return left bytes 0x20 and 0x1f before にほんご. Two repeats saved the selected candidates 日本語訳 and 日本語字幕 without extra bytes. 0x1f is the old character of the Down arrow, so the input method most likely gave the key back as text. Such a character no longer reaches the shell. The space isn’t explained yet.
- [x] (S) On macOS, a live split quoted a Finder path with spaces. It accepted a single line from another app and kept that line intact when a two-line drop was dismissed.

## Use a shell

- New Tab → Terminal or Run in Terminal from desktop setup. Resolve checkout and working directory. Open or reattach a PTY with current grid size. Feed a requested first command only once after the shell speaks. Distinguish waiting for first output from failed opening.
- Render terminal escape sequences, alternate screens, scrolling and selections. Support keyboard, mouse button/drag/wheel, clipboard and eligible drops. Send visibility, focus and size changes when moving or resizing a split. Maintain keyboard focus across view moves. Route window and pane commands before ordinary shell keys. Focused ⌘K clears the terminal. Preserve Copy/Paste and warnings for unsafe paste or application clipboard access with Allow/Cancel.
- Separate live and replayed output. Avoid replaying replies or double-echoing predictions. Reassert size on reconnect, resume by sequence and resend only unacknowledged frames. Handle large bursts with merged frames and a 4 MiB inbound queue. Distinguish detach from close. Report exit code or terminal error, offer Restart Terminal or close and reopen on startup failure. Archived pane shows Terminal Ended without input.

The setup button says **Run in Terminal** because it sends a command after the first output. The inspector passes the command only to the new pane. A machine can provide a custom installer command, so the shell shows that command for confirmation before sending it. A restored pane never receives another copy. Commands containing control characters are refused.

File drops quote each path separately. Text drops use the paste checks. A pending question cannot be replaced by another paste. The input limit applies before showing a large paste for confirmation.

Terminal output, acknowledgments and heartbeats leave the input method's marked text alone. Clearing, resetting or restarting the terminal discards it.

## Relaunch and wire

Layout stores pane and target. Server owns PTY and buffer. Restore by identity when available. First-command queue, selection, predictions and in-flight socket state are transient. POST `/v1/terminals` with session, cwd, dimensions and attach intent. Connect to returned websocketPath. Exchange input/reply, resize, focus/hidden, clear and ping. Handle ready, ack, pong, size, output, exit and error.

The device stores the terminal ID and scroll row with each split. It never writes terminal output or input into the layout. Closing the window detaches. Explicitly closing a terminal ends its process, and reopening the closed pane gets a fresh resource. Program titles can contain commands and paths, so the shared tab keeps its name.

A quiet socket gets a ping every five seconds. A missing pong resumes the same shell by output sequence. Keyboard retries retain their client ID and original sequence numbers, ahead of any new size or focus claim. Replayed output cannot request a clipboard write or send a device reply. A missing process keeps its last screen and offers Restart.

The worker merges adjacent live or replay writes separately and yields after 64 messages or 128 KiB. It waits for the UI to collect that burst before reading more, while still accepting input and resize requests. A single larger frame can take the burst up to 4 MiB.

## Parity check

Interrupt output while typing. Pending input is bounded at 64 KiB, unacknowledged data at 256 KiB. Ping every five seconds. Confirm replay cannot double-type a user command. The inherited context menu includes Copy, Paste, Select All, Reset Terminal and Terminal Read-only alongside Restart Terminal.

Related Swift tests include [TerminalTransportReconnect](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/TerminalTransportReconnectTests.swift), [TerminalTransportReplay](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/TerminalTransportReplayTests.swift), [TerminalInboundFrames](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/TerminalInboundFramesTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Panes` — [TerminalPane.swift](../../../apps/macos/Codevisor/Features/Panes/TerminalPane.swift)
- `apps/macos/Codevisor/Features/Terminal` — [TerminalSurfaceView.swift](../../../apps/macos/Codevisor/Features/Terminal/TerminalSurfaceView.swift), [GhosttyTerminalSurface.swift](../../../apps/macos/Codevisor/Features/Terminal/GhosttyTerminalSurface.swift), [CodevisorGhosttyApp+Actions.swift](../../../apps/macos/Codevisor/Features/Terminal/CodevisorGhosttyApp+Actions.swift), [CodevisorGhosttyApp+Config.swift](../../../apps/macos/Codevisor/Features/Terminal/CodevisorGhosttyApp+Config.swift), [TerminalFirstCommands.swift](../../../apps/macos/Codevisor/Features/Terminal/TerminalFirstCommands.swift), [TerminalFocusController.swift](../../../apps/macos/Codevisor/Features/Terminal/TerminalFocusController.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Terminal` — [TerminalController.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Terminal/TerminalController.swift), [TerminalTransport.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Terminal/TerminalTransport.swift), [TerminalTransport+Receive.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Terminal/TerminalTransport+Receive.swift), [TerminalInboundFrames.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Terminal/TerminalInboundFrames.swift), [EchoPredictor.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Terminal/EchoPredictor.swift), [TerminalEscapeTokenizer.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Terminal/TerminalEscapeTokenizer.swift)

- Additional sources — [SurfaceView_AppKit.swift](<../../../apps/macos/Codevisor/Vendor/GhosttySwift/Ghostty/Surface View/SurfaceView_AppKit.swift>)

[All areas](README.md)
