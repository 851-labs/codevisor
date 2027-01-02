# Ten minutes on Windows 11

## Hardware checklist

- [ ] **Bare desktop, still open on x64 and Arm64.** Run the installed build on a fresh Windows 11
  standard account before installing developer tools. The managed Windows Server rehearsal had a
  management server and its own Node runtime. It cannot establish the bare desktop result.
- [ ] Run the interactive checks below on real graphics hardware on both processors.
- [ ] Leave a chat and a terminal open. Sleep and wake the computer, check the reply and
  terminal, then minimize and reopen Codevisor from the tray. Quit and start it again.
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
| 3–5 | Open search with Ctrl+K. With US-International type apostrophe then e. Switch to Japanese, type `nihon`, press Space, change the candidate and press Enter. Repeat with Escape. Type `kyouhaiitenkidesu`, press Space and then the right arrow. | One é appears. The candidate list follows the caret, Enter commits once, and Escape cancels composition without running a command. The arrow moves a highlight to the next part of the sentence. |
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
These are provider labels and roles. Spoken output and the announcement of a new reply remain open.

In the live window with a scratch server and simulated agent, Japanese and Chinese input
committed in the composer and terminal. Enter committed Japanese in Find without sending a
message. UI Automation exposed Message as an edit, Copy answer and Send as buttons and
the disabled state of Send. In Night sky, move focus to Search settings and check that
the selected page stays readable. Restore the previous theme after the check.

With a reply on screen, let the window settle and check that its main thread sleeps between
events. Send again to check that it wakes. Quit with Ctrl+Q while the chat is visible and
confirm that the process exits. A quiet preview socket must stop polling on cancellation.

## Comparing the pictures

The Windows check keeps `client-pictures-windows` for seven days. Picture differences are
reported for review. Keep approvals out of feature pull requests. Follow
[the Swift comparison guide](../../../apps/client/docs/REFERENCE.md) in both themes.
Match the scene and window size first. The Windows `chat` picture shows a question awaiting
input. Use `./b compare chat-done --light` and `--dark` for the completed conversation.

The approved set uses the Windows 11 generation of Segoe UI Emoji, also on the Server 2025
runner. Server 2022 has older glyphs with black outlines and different advances. A single
hand can shift the rest of a line. Compare on the same OS generation before approving.

### First full-size review

These observations cover both light and dark at 1280 × 820, or 600 × 820 for the drawer.

- DirectWrite draws Inter and JetBrains Mono. Core Text draws the Mac system faces. Line heights,
  row positions and wrapping agree in these samples. Individual letter widths still vary. The first
  sidebar title fits one fewer letter before the ellipsis on Windows. Keep natural shaping and
  the same tracking as Linux. Hard-coding the break would fail at other sizes.
- Ink edges differ, most visibly on small light text in dark mode. Windows now fills partially
  covered pixels before spreading ink outside a stroke, using the same four ink amounts as Linux.
  Metal and wgpu also round antialiased edges differently on status dots, thin borders and shadows.
- The first review below predates Codevisor's icons. Windows now links the same outline tables as
  Linux and macOS. Linux and Windows share the path geometry, weights and pixel alignment.
  Windows fills each monochrome path at eight samples per axis and caches the coverage in the
  text atlas. The native caption buttons keep their Windows arrangement.
  The DirectWrite test links a small table of its own and checks the ink and hole at five scales.

| Scene | Findings in light and dark |
| --- | --- |
| New chat | The prompt stays centered. The compose symbol and letter shapes differ. |
| Tabs | Chat, terminal and globe outlines differ. The selected title truncates at the same places and the inspector lines up. |
| Split | New tab, new chat, terminal, browser and change symbols differ. Waiting for the simulated frame to finish fixed the offset focus outline. |
| Drawer | Waiting also removed a three-point overshoot and soft text. Both drawers end at 270. The exposed Terminal tab starts farther left and the browser title has more room on Windows. The Mac reserves 90 points for traffic lights. Headless Windows has no caption buttons, so it no longer reserves 138 points on the right. |
| Review | Code braces, file, eye, disclosure, expansion and diff controls use different glyphs. The line numbers, colored rows, word highlights and last visible line align. |
| Files | Search, upload, folder, image and document symbols differ. Search, tree rows and status letters align. |
| Editor | Braces replace angle brackets in the breadcrumb. The gutter, indentation, current row and code columns align. |
| Palette | Search glyph and shadow edges differ. Ctrl, Shift and Alt labels take more room than Mac key symbols and describe the actual Windows bindings. The right edge, caret and selection align. |


## Windows startup

The [earlier desktop run](TOOLS.md#windows-desktop-measurements) on the same InstaBox x64
Windows Server 2025 desktop took 5,335 ms and 400.35 MB private. It has 8 virtual processors,
an EPYC 9554P, 16 GiB and Microsoft Basic Display Adapter. The client loaded D3D12 and
`d3d10warp.dll`. All runs below used the software adapter, a fresh private sample profile and
`--samples --open add-skin-tones-to-the-picker`. They exclude the compiler and the server.

### Where it went

A diagnostic build of `87056f36c` logged process creation time, private bytes, working set and
read counters at each boundary. Times below are cumulative milliseconds since process creation.
The external stopwatch also includes the launch call, polling for a responsive uncloaked window
and flushing the compositor. That run took 5,366 ms.

| Boundary | ms | Private MB |
| --- | ---: | ---: |
| C runtime initializer after the loader | 64 | 2.34 |
| First Blood UI clock call and window open | 66 | 5.36 |
| Start creating renderer | 70 | 5.58 |
| Adapter selected | 93 | 7.66 |
| Device created | 95 | 278.39 |
| WGSL module and shared objects ready | 106 | 280.50 |
| DirectWrite factory, fallback, fonts and CPU atlas ready | 117 | 288.38 |
| First layout submitted to renderer | 134 | 298.27 |
| Shaped 326 glyphs and uploaded atlas | 139 | 298.30 |
| Quad and glyph pipelines ready | 540 | 301.60 |
| Blur and contrast pipelines ready | 584 | 302.91 |
| General glass pipeline ready | 3,992 | 308.14 |
| Swap chain and final copy pipeline ready | 4,040 | 375.48 |
| First hidden frame presented | 4,075 | 392.09 |
| Second frame presented | 4,953 | 399.75 |
| Activation repaint presented | 5,234 | 399.93 |

The 17 ms between fonts and rendering also includes host setup and layout. DirectWrite opened
all three bundled font files and initialized nine slots plus the symbol fallback. It rasterized
glyphs on demand. The font phase includes the 4 MiB CPU atlas. The GPU atlas is another 4 MiB.
At 1,216 × 692 the target, the copy under glass and two near textures need about 13.46 MB
together. Two half-size blur mip chains add about 2.24 MB. Those are logical texture sizes
inside allocator blocks. Adding them to private bytes would count them twice.

Device creation alone cost 270.73 MB before any window textures. Reducing the D3D12
descriptor count from one million to 65,536 saved about 60 MB with the same stock library.
A separate run with wgpu's memory usage hint instead of its default performance hint cut the
device step from 271 to 82 MB with the original descriptor count. Both changes plus 4 MiB
blocks brought the step to about 18 MB. Private bytes count committed memory. At 400 MB
private the original working set was only 113 MB. These deltas isolate allocation policy
but do not identify the owner of every allocation.

The original binary shipped shader source. Pipeline creation included translation, FXC and
driver work. The first frame used individual glass pieces with no lens, ripple or theme
transition. Compiling that case separately cut its pipeline from 3,408 to about 410 ms.
The Windows build now runs the same pipeline descriptions through wgpu on WARP during the
build and embeds the 25 resulting stages. The match includes generated HLSL, entry point,
stage and compiler flags. Other inputs still compile normally. No shader is read from a
user-writable cache at launch. The measured single-glass pipeline then took about 26 ms.

The original trace recorded 0.00 MB of process read transfers through presentation. This
does not count mapped executable pages, the OS file cache or another process's reads.

With Defender running, copying the executable and runtime into three new directories took
10, 7 and 10 ms. First launch versus immediate relaunch took 1,100/989, 1,053/1,006 and
1,073/957 ms. The profile was new every time. This measures the effect of a new copy with
warm filesystem caches. Scanner CPU counters were inaccessible, so none of the 47–116 ms
difference can be assigned specifically to Defender.

### After

In an intermediate trace the device was ready at 89 ms (24.97 MB private), fonts at 111,
the atlas at 133 and the first hidden presentation at 233. Acquiring the next swap chain
image took another 646 ms on WARP. The requested workspace used to arrive as a second
frame. The client now opens it before layout and paints the active caption before showing
the window. This also avoids an extra activation repaint. At 30 fps the first visible
frame showed the workspace with no white or empty frame.

| Run | Usable window, median ms | Private MB, median |
| --- | ---: | ---: |
| Earlier desktop measurement (one launch) | 5,335 | 400.35 |
| Five launches immediately after rebuilding | 1,058 | 100.70 |
| Eleven launches on the idle desktop | 957 | 100.70 |

The idle series ranged from 941 to 1,005 ms. The very first launch after the build took
1,760 ms. The one-second goal holds for typical repeats, not consistently on first use.
Run `./b speed --startup` to check for a regression. It rejected the instrumented original
at 5,520 ms and 401.72 MB. All 36 light and dark sample PNGs were byte-identical to the
same checkout linked with stock wgpu. This comparison does not approve new references.

The first native archive menu, command palette and quit sheet showed complete content
and glass together in desktop recordings. A diagnostic run timed keydown to submission,
then waited for GPU completion and DWM. The first Ctrl+K took 5.71 ms to submit and
220.69 ms total. Four repeats took 110–194 ms total. Ctrl+Q took 3.01 ms to submit and
79.40 ms total on first use, 109 ms total on repeat. These waits include previously queued
work and force synchronization. The palette can still feel slow on software rendering.

WARP executes graphics work on the CPU and uses system memory for graphics resources.
The D3D12 descriptor and heap reservations and FXC compilation also exist with hardware.
There is no paired GPU run to isolate how much of the wait or private memory is unique
to software rendering. Repeat on Windows 11 with a physical GPU and on Arm64.

### Building the optimized client

Use the Windows client commands in `./b` with the Visual Studio developer environment,
Git, Clang and a native MSVC Rust toolchain with Cargo. Arm64 needs `LIBCLANG_PATH` if Clang
does not include libclang. The first build fetches the pinned wgpu-native sources and runs
the renderer on WARP to compile stages. Subsequent builds reuse a static library under
`build/windows-shaders` keyed by architecture and source. Without a matching cache or
native Rust toolchain the script warns and uses stock wgpu. Direct Blood builds also use
stock wgpu. The installed executable needs none of these build tools.

The baker and client select FXC explicitly for Direct3D 12. Check for WARP and
`d3dcompiler_47.dll` if device creation fails. Leaving compiler selection on automatic
lets wgpu choose DXC when the SDK places `dxcompiler.dll` on PATH. The pipelines then
succeed without calling the FXC recorder. On the original failing revision, adding the
SDK bin directory to PATH took the stage count from 25 to zero. With explicit selection
both builds emitted the same 25 bytecode files, byte for byte.

## First command palette

On the same x64 WARP desktop and sample workspace the first Ctrl+K took 220.69 ms in
the earlier trace. A frame breakdown showed two full-window blurs costing about 110 ms
together, including one for a 28-point field. The software renderer now keeps the page
behind the overlay. Windows gives it a chance to prepare a blur after 500 ms without a
new frame. The small field only needs nearby texels. If the window has not settled, only
the tiles that changed since the last blur are blurred again ("Only what changed" in
[RENDERER.md](RENDERER.md)).

Five fresh windows, each already settled, took 89.18, 84.76, 94.48, 97.76 and 85.98 ms
from keydown to completion of the first nonempty frame and a compositor flush. Median
89.18 ms. This is a synchronized diagnostic measurement, not the time for a key pressed
while the window is still opening. The renderer test compares an immediate open with
one after preparation and checks that changing the page invalidates the saved pixels.
