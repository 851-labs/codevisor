# Ten minutes on Windows 11

## Hardware checklist

- [ ] **Bare desktop, still open on x64 and Arm64.** Run the installed build on a fresh Windows 11
  standard account before installing developer tools. The managed Windows Server rehearsal had a
  management server and its own Node runtime. It cannot establish the bare desktop result.
- [ ] Run the interactive checks below on real graphics hardware on both processors.
- [ ] With a microphone and speakers, try Win+H with disposable text. Check Japanese conversion,
  Pinyin, AltGr, dead keys and Win+period in the composer, search and terminal. Cancel a composition
  before submitting. The cancelled text must never reach the server.
- [ ] Record Narrator's actual words for a selected workspace, folded machine, chat tab and Settings
  checkbox. Receive one reply, move focus away and back, then reconnect. Hear the reply only once.

### Clean installation

Start without Codevisor, Node, the Visual C++ redistributable or separately installed Inter and
JetBrains Mono. Keep Windows components and system fallback fonts. Use only disposable data.
Stop and record the step if Windows asks for elevation.

1. Use a fresh PowerShell session with `$env:Path = "$env:SystemRoot\System32;$env:SystemRoot"`.
   Install per user and launch the Start shortcut from that session. Check the sidebar connects
   without a sign-in. Open `codevisor://` and a workspace link and check the client PID stays the same.
2. Check the running client and server executables and loaded modules. Every non-Windows dependency
   must come from the installation. Check the full path of each Visual C++ runtime DLL, even when a
   system copy exists. DirectWrite is a Windows DLL. Inter, Inter Italic and JetBrains Mono are
   [embedded font bytes](../ui/linux/faces.c) that [DirectWrite opens in memory](../ui/windows/text_win.c).
   Compare all three with the installed client image and check proportional and monospace text.
3. Match the PID in the app's own `server-port.json` to the installed server. Check that its loopback
   port serves `/v1/health` and that the live workspace cache appears under the app's data folder.
   Close the app and verify its server exits. Uninstall and check that programs, generated browser
   helpers, Start shortcut, URL handler and uninstall entry are gone and user data remains.

On a managed desktop, give the app a private home, data, cache, logs, temporary directory and port.
Pass only the environment it needs. Never use copied sign-ins or the management server's service or
folders. Check file, registry and service activity for the app's process tree with an available trace.
Module paths and the port check alone cannot establish that no other files or services were accessed.
Record any missing trace as unverified.

### Interactive checks

Use a current x64 or Arm64 build with the matching processor. Start with `./b client --samples` in a developer shell. Leave `UI_GPU` unset. Use made-up text and an empty local folder. Have Japanese Microsoft IME and US-International ready, and two displays at different scales if available.

| Minutes | Try | What to check |
| --- | --- | --- |
| 0–2 | Hover Maximize, choose a Snap Layout, then use Win+Z. Drag by the empty toolbar, double-click it, and try the caption buttons. | Windows offers layouts. Moving, resizing and restoring leave the toolbar usable without flashes or a second title bar. |
| 2–3 | Move between 100% and 150% monitors while resizing. Switch Windows between light and dark. | Text and icons sharpen at the new scale, the pointer still hits the right row and all three system buttons remain clear of the inspector. |
| 3–5 | Open search with Ctrl+K. With US-International type apostrophe then e. Switch to Japanese, type `nihon`, press Space, change the candidate and press Enter. Repeat with Escape. | One é appears. The candidate list follows the caret, Enter commits once, and Escape cancels composition without running a command. |
| 5–6 | Try Ctrl+A, C, X and V in search with an emoji from Win+period. Close search. Use F10, Alt and arrow keys in the menus, then Ctrl+B and Ctrl+Alt+B. | Emoji stay intact, accelerators agree with the menus and focus returns to the window. |
| 6–8 | Scroll a long review with the touchpad, drag a split, then try a tap, pan, hold and drag on a touchscreen. Drop a disposable file into Files. Open and cancel the file picker. | Movement follows the hand. Scrolling never clicks a row. The picker returns focus and the drop has one destination. |
| 8–10 | Turn Narrator on with Win+Ctrl+Enter. Navigate the sidebar and search by keyboard. Minimize and restore, then turn Narrator off. | Hear the control name, role and selection once. Focus stays visible and returns to the same control. |

Record the Windows build, processor, display scales and GPU, the first failing step and what happened. Mark unavailable devices or commands as untested. Repeat on the other processor. For hardware speed, separately run `./b speed` on AC power and keep the machine details with the results.

### Windows Server 2025 desktop rehearsal

On the x64 sample desktop, Japanese Microsoft IME, Microsoft Pinyin, US-International and
Win+period produced 日本, 中文, é, €, and 😊 in the terminal, terminal search, command palette
and Settings search. Win+H opened. There was no microphone or playback endpoint.

With Narrator running, UI Automation reported the Workspaces list, the “Add skin tones to the
picker” radio button, “Nothing has been said here yet.” as text, the Search settings edit and
the Open at login, Menu bar mode and Ask before quitting checkboxes. Speech recap did not open.
These are provider labels and roles. Spoken output, the composer and reply delivery remain open.

## Comparing the pictures

On Windows, `./b pictures` defaults to WARP and compares with `apps/client/pictures/windows`. Leave
`UI_GPU` unset when approving. Compare the results at 100% with the Mac originals one directory up,
then use `./b pictures --approve` on Windows. Review the PNG diff before committing. The Windows
client job runs the comparison after the renderer test. Changed or removed pictures fail the check.
The shared picture tool lists new scenes for review.

### First full-size review

These observations cover both light and dark at 1280 × 820, or 600 × 820 for the drawer.

- DirectWrite draws Inter and JetBrains Mono. Core Text draws the Mac system faces. Line heights,
  row positions and wrapping agree in these samples. Individual letter widths still vary. The first
  sidebar title fits one fewer letter before the ellipsis on Windows. Keep natural shaping and
  the same tracking as Linux. Hard-coding the break would fail at other sizes.
- Ink edges differ, most visibly on small light text in dark mode. Windows now fills partially
  covered pixels before spreading ink outside a stroke, using the same four ink amounts as Linux.
  Metal and wgpu also round antialiased edges differently on status dots, thin borders and shadows.
- At this review the clients still requested system symbols. Windows uses MDL2 on both the desktop and the Server 2022 runner. The wider pane toggles, pencil,
  machine and connection marks, ellipses and the symbols below are temporary differences.
  Recheck all pictures when the shared Codevisor artwork replaces them. Native caption buttons
  belong to the live window and keep their Windows arrangement.

| Scene | Findings in light and dark |
| --- | --- |
| New chat | The prompt stays centered. The compose symbol and letter shapes differ. |
| Tabs | Chat, terminal and globe outlines differ. The selected title truncates at the same places and the inspector lines up. |
| Split | Grid, new chat, terminal, browser and change symbols differ. Waiting for the simulated frame to finish fixed the offset focus outline. |
| Drawer | Waiting also removed a three-point overshoot and soft text. Both drawers end at 270. The exposed Terminal tab starts farther left and the browser title has more room on Windows. The Mac reserves 90 points for traffic lights. Headless Windows has no caption buttons, so it no longer reserves 138 points on the right. |
| Review | Code braces, file, eye, disclosure, expansion and diff controls use different glyphs. The line numbers, colored rows, word highlights and last visible line align. |
| Files | Search, upload, folder, image and document symbols differ. The manifest has a dot in place of the list symbol. Search, tree rows and status letters align. |
| Editor | Braces replace angle brackets in the breadcrumb. The gutter, indentation, current row and code columns align. |
| Palette | Search glyph and shadow edges differ. Ctrl, Shift and Alt labels take more room than Mac key symbols and describe the actual Windows bindings. The right edge, caret and selection align. |
