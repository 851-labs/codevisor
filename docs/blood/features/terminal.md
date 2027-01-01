# Terminal and shell continuity

## Left

- [ ] (L) Reopen a workspace or switch clients and get the same running shell, directory, scroll position, output and grid. Closing a window should detach, closing the terminal should end it, and an archived terminal must stay ended.
- [ ] (M) Keep typing in the right shell when I move a split, resize, hide a tab or come back. Tell the machine which pane is visible and focused and restore the size after reconnecting.
- [ ] (M) Start a terminal from setup or a task in the intended folder. Show when it is waiting for the shell, run the requested command once after the first output and let me retry startup. waits for client-inspector
- [ ] (L) Interrupt a real session mid-command and resume at the right output line. Keep my typing through a short interruption and never repeat a command, terminal reply or clipboard request during replay.
- [ ] (M) Detect a stalled connection even when the shell is quiet. Check every five seconds, show when I am reconnecting and ask before starting a replacement shell.
- [ ] (M) Keep typing and scrolling responsive during a large build. Keep memory use bounded and show each keystroke only once.
- [ ] (M) Work in full-screen tools over a real connection with wide text, emoji, composed input, mouse selection, scrolling and special keys. Keep pane shortcuts ahead of shell keys and ⌘K scoped to the focused shell.
- [ ] (M) Drop supported files or text into a shell. Confirm unsafe pastes and clipboard access, and cancel without sending anything.
- [ ] (S) Use Copy, Paste, Select All, Reset, Read-only and Restart from the menu in a live split. See the exit code or error, then restart or close and reopen a failed shell.

## Use a shell

- New Tab → Terminal or Open Terminal from setup/tasks. Resolve checkout and working directory. Open or reattach a PTY with current grid size. Feed a requested first command only once after the shell speaks. Distinguish waiting for first output from failed opening.
- Render terminal escape sequences, alternate screens, scrolling and selections. Support keyboard, mouse button/drag/wheel, clipboard and eligible drops. Send visibility, focus and size changes when moving or resizing a split. Maintain keyboard focus across view moves. Route window and pane commands before ordinary shell keys. Focused ⌘K clears the terminal. Preserve Copy/Paste and warnings for unsafe paste or application clipboard access with Allow/Cancel.
- Separate live and replayed output. Avoid replaying replies or double-echoing predictions. Reassert size on reconnect, resume by sequence and resend only unacknowledged frames. Handle large bursts with merged frames and a 4 MiB inbound queue. Distinguish detach from close. Report exit code or terminal error, offer Restart Terminal or close and reopen on startup failure. Archived pane shows Terminal Ended without input.

## Relaunch and wire

Layout stores pane and target. Server owns PTY and buffer. Restore by identity when available. First-command queue, selection, predictions and in-flight socket state are transient. POST `/v1/terminals` with session, cwd, dimensions and attach intent. Connect to returned websocketPath. Exchange input/reply, resize, focus/hidden, clear and ping. Handle ready, ack, pong, size, output, exit and error.

**Reconsider** A generic reopen suggestion loses context about whether a process survived. Make reconnect and starting a replacement distinguishable.

## Parity check

Interrupt output while typing. Pending input is bounded at 64 KiB, unacknowledged data at 256 KiB. Ping every five seconds. Confirm replay cannot double-type a user command. The inherited context menu includes Copy, Paste, Select All, Reset Terminal and Terminal Read-only alongside Restart Terminal.

Related Swift tests include [TerminalTransportReconnect](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/TerminalTransportReconnectTests.swift), [TerminalTransportReplay](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/TerminalTransportReplayTests.swift), [TerminalInboundFrames](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/TerminalInboundFramesTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Panes` — [TerminalPane.swift](../../../apps/macos/Codevisor/Features/Panes/TerminalPane.swift)
- `apps/macos/Codevisor/Features/Terminal` — [TerminalSurfaceView.swift](../../../apps/macos/Codevisor/Features/Terminal/TerminalSurfaceView.swift), [GhosttyTerminalSurface.swift](../../../apps/macos/Codevisor/Features/Terminal/GhosttyTerminalSurface.swift), [CodevisorGhosttyApp+Actions.swift](../../../apps/macos/Codevisor/Features/Terminal/CodevisorGhosttyApp+Actions.swift), [CodevisorGhosttyApp+Config.swift](../../../apps/macos/Codevisor/Features/Terminal/CodevisorGhosttyApp+Config.swift), [TerminalFirstCommands.swift](../../../apps/macos/Codevisor/Features/Terminal/TerminalFirstCommands.swift), [TerminalFocusController.swift](../../../apps/macos/Codevisor/Features/Terminal/TerminalFocusController.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Terminal` — [TerminalController.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Terminal/TerminalController.swift), [TerminalTransport.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Terminal/TerminalTransport.swift), [TerminalTransport+Receive.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Terminal/TerminalTransport+Receive.swift), [TerminalInboundFrames.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Terminal/TerminalInboundFrames.swift), [EchoPredictor.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Terminal/EchoPredictor.swift), [TerminalEscapeTokenizer.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Terminal/TerminalEscapeTokenizer.swift)

- Additional sources — [SurfaceView_AppKit.swift](<../../../apps/macos/Codevisor/Vendor/GhosttySwift/Ghostty/Surface View/SurfaceView_AppKit.swift>)

[All areas](README.md)
