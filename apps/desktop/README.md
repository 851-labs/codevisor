# Codevisor Rust desktop alpha

An independent GPUI client for Codevisor Server. It shares the server's data and APIs with the Swift clients. A prompt, file edit, terminal command, archive, or settings change reaches the selected server and can affect other clients. Use the worktree development server for testing.

## Run from the repository root

For a standalone development session, run `node apps/desktop/dev.mjs run --local-server` from a full checkout with Bun dependencies installed and a compatible Node runtime. This builds the Rust app and fills in missing server and networking builds. It reuses existing server files so other development sessions can keep running. After editing server code, rebuild that workspace separately. Use `--no-build` to skip all builds. The launcher needs working native server dependencies, including SQLite and the terminal module. Packaged clients still require a separate server.

Rust starts its own loopback server on an available port and verifies its process and startup identity before connecting. The server stops when Rust exits. An unexpected stop on the selected server triggers one automatic recovery attempt. If it stops again within a minute, use **Connect to Local Server** to retry.

The client profile lives in `tmp/desktop/local-server/client`. The server keeps its own database, home, caches, repositories and worktrees beside that profile. Deleting app data leaves the server and its projects intact. Keep any work you want to save outside temporary storage. This mode skips worktree server discovery and Cloud sign-in and cannot be combined with `--profile`, `--welcome`, `--connect` or `--server`. Harness discovery can run installed tools and download files. As with other local servers, opening an existing folder gives the server access to it.

On macOS start `bun run dev` in the worktree, then run `node apps/desktop/dev.mjs run` in another terminal. The launcher looks for this worktree's development server and uses a separate app identifier and profile. It never reads the Swift client's saved credentials.

If the server starts later or restarts, choose **File → Connect to Server… → Connect to Worktree Server**. The development client checks the local process and boot identity, shows startup progress, and waits for a healthy server. Escape returns to the picker. The worktree action leaves server startup to `bun run dev` and ignores the manual address and token.

To connect to an existing server on any platform, run `node apps/desktop/dev.mjs run --connect` and enter the address and optional token of a reachable development server. For a repeatable launch use `--server https://your-server` or set `CODEVISOR_DESKTOP_SERVER` and `CODEVISOR_DESKTOP_TOKEN` together. Keep tokens out of arguments and version control. Use `--profile PATH` for a fresh test profile.

On Linux, a virtual GPU can produce a black window even after the server connects. Use `node apps/desktop/dev.mjs run --connect --software-rendering` with Mesa OpenGL for an Xvfb session or to diagnose rendering problems.

Build from the full checkout. Terminal fonts and harness marks are compiled from existing assets in apps/ios and packages/swift. Install Node, rustup and the native build tools for the platform. The client pins its own Rust toolchain. The source highlighter uses C++17 and the existing Tree-sitter grammars, queries and themes in `packages/swift`. Cargo builds the grammars separately so UI and theme changes can reuse the compiled parsers.

Fenced code in assistant replies uses the same highlighter as the editor. Each rendered document can highlight up to 16 labeled blocks, 64 KiB of source and 4,096 color spans. In ordinary chats, scroll horizontally to read long lines or use Find in chat to reveal a match. The Copy button stays visible and copies the entire block.

- macOS requires Xcode and its command line tools.
- Windows requires MSVC C++ build tools, the Windows SDK and WebView2.
- Linux requires a C/C++ toolchain, pkg-config, clang, GTK 3, WebKitGTK 4.1, libsoup 3, Vulkan, X11/XCB, Wayland, fontconfig, libxkbcommon, ALSA and D-Bus development libraries.

## Develop

The Node wrapper sets the working directory so Cargo uses the local manifest, lockfile and toolchain. The default development profile enables incremental compilation with debug symbols off. It optimizes the regular expression libraries used by syntax highlighting. This adds work to a cold build and speeds up opening source files on subsequent runs. Use package-specific tests to avoid relinking unrelated panes. After building, use `node apps/desktop/dev.mjs run --no-build` to relaunch the last debug binary with its compiled features. Omit that option after editing the source. On macOS, development launches reuse unchanged app files and refresh the executable, resources and profile settings independently.

```sh
node apps/desktop/dev.mjs build --locked
node apps/desktop/dev.mjs test --locked -p codevisor-desktop -p desktop-core
node apps/desktop/dev.mjs test --locked -p desktop-chat -p desktop-transcript
node apps/desktop/dev.mjs test --locked -p desktop-notifications --lib
node --test apps/desktop/crates/browser/tests/scripts.mjs
node apps/desktop/dev.mjs clippy -p codevisor-desktop --no-deps
node apps/desktop/dev.mjs bundle
```

The notification tests run independently of GPUI and Settings. The inspector receives its HTML preview from the app at startup. To check changes to that integration, run the desktop client and toggle Preview on an HTML file. When adding native source or header files to the browser or media crate, list them in its build script so incremental builds pick up edits.

`bundle` produces an unsigned development client under `apps/desktop/.artifacts`. For an independent Rust Alpha app and ZIP, see [local packaging](packaging/README.md). The `package` command can include a prepared Codevisor Server with `--server-runtime`. Use `run-package` with a disposable profile for isolated testing. Both packaging paths leave the release channels and existing macOS and iOS apps alone.

## Compare with Swift

Run `node apps/desktop/dev.mjs run --live-layout` to adjust layout without rebuilding. Edit `apps/desktop/dimensions.json` while the debug client is running. The watcher applies all fields together and keeps the last valid values through missing, incomplete or out-of-range saves. Ordinary builds embed these defaults. Release builds disable the watcher.

On macOS and Linux, use `node apps/desktop/dev.mjs run-ui` when alternating between interactive checks and offscreen frames. It starts a live layout session using the same debug build as `frame`, including the relay, screen and voice features. Both commands accept `--no-build` to reuse the last shared executable, even after an ordinary `run`. Rebuild with either command after editing Rust. On macOS the launcher keeps a copy-on-write snapshot where supported. An unchanged Cargo output reuses the renderer after a byte and mode comparison, keeping the development app’s verified signature valid. The usual development profile and connection options apply to the interactive app.

The `transcript` group adjusts line height, paragraph and heading spacing, the gap before a list, list indentation and code panels. Spacing supports fractional logical pixels. Keep a conversation open while editing those values. The client remeasures its transcript rows with each accepted change.

`test-ui`, `check-ui` and `clippy-ui` default to the desktop binaries and the UI, icons, chat, bots, browser, transcript, inspector, syntax, projects and settings libraries. Select `desktop-media` and `desktop-core` separately with `--only`. Media's PDF tests enable embedded fonts and character maps that can cause Cargo to build extra variants of the chat and desktop tests.

Repeat `--only <package>` or `--only=<package>` once per distinct package before `--`. Include `codevisor-desktop` to target the binaries alongside libraries. All three commands keep the desktop package in the build with `--all-features --locked` so dependencies share the same features. A trailing test name filters the selected suites.

```sh
node apps/desktop/dev.mjs test-ui --only desktop-transcript copy_confirms -- --nocapture
node apps/desktop/dev.mjs test-ui --only desktop-media
node apps/desktop/dev.mjs check-ui --only desktop-chat --only=desktop-transcript
node apps/desktop/dev.mjs clippy-ui --only codevisor-desktop --only desktop-ui --no-deps -- -D warnings
```

On macOS and Linux, the debug frame command uses GPUI's offscreen renderer with a temporary profile. It opens no app window and requests no screen recording permission. Native window controls, backdrop materials and focus can differ from a visible app.

Add `--hover 124,169` to a Settings or worktree frame to place a virtual pointer at that position in logical points from the top left. Choose whole numbers inside every variant. The renderer uses the same pointer position at 1× and 2× without clicking or moving the mouse.

To render Settings → General offline, use `node apps/desktop/dev.mjs frame --settings --output tmp/evidence/settings-rust.png --variant 780x560:dark`. Add `--section shortcuts` to check the keyboard reference. Its toolbar search accepts action names, context, key symbols and written chord names like `command-t`. The default is 900×612. Settings accepts sizes from 780×560 through 2560×1600. Choose a fresh output path and omit worktree and composer options.

Worktree captures use a read-only connection to the checkout's running `bun run dev` server. Interactive plugins remain unloaded. Their cards show the plugin and tool names from the transcript.

```sh
mkdir -p tmp/evidence
node apps/desktop/dev.mjs frame --worktree --output tmp/evidence/new-rust.png
node apps/desktop/dev.mjs frame --worktree --bots --output tmp/evidence/bots-rust.png
node apps/desktop/dev.mjs frame --worktree --tab "archive:$PANE_ID" --output tmp/evidence/archive-rust.png
node apps/desktop/dev.mjs frame --no-build --worktree --tab "$SESSION_ID" --hide-sidebar --output tmp/evidence/reply-rust.png
```

Add `--new-tab tab`, `--new-tab right` or `--new-tab below` to a worktree chat or file frame to capture the inline New Tab picker. The frame uses an isolated local layout and skips plugin discovery. For example, `node apps/desktop/dev.mjs frame --worktree --tab "$SESSION_ID" --new-tab right --output tmp/evidence/picker-rust.png` captures a chat with a focused picker beside it.

Replace `--new-tab` with `--side-chat` to capture the empty Side Chat composer in the same three positions. The source must belong to the active local checkout. The frame keeps the draft in memory and never creates a session.

Capture an open workspace image with `--worktree --tab "file:$PANE_ID"`. For another image beside a registered file, pass a visible filename to `--open-image`. The temporary preview is local to the frame. The renderer verifies both files, waits for the actual image and rechecks the selection before publishing. Use a static PNG, JPEG or WebP up to 24 MiB within the desktop viewer’s decode limits.

```sh
node apps/desktop/dev.mjs frame --worktree --tab "file:$PANE_ID" --open-image chart.png --inspector --output tmp/evidence/image-rust.png
```

For a side-by-side view, choose an open local chat or text file and another open text file in the same workspace. The frame uses the real split layout and starts with the left pane focused. At widths below 960 points, `--inspector` opens the Files drawer over the right side.

```sh
node apps/desktop/dev.mjs frame --worktree --tab "$SESSION_ID" --split-with "file:$PANE_ID" --output tmp/evidence/split-rust.png
node apps/desktop/dev.mjs frame --worktree --tab "file:$LEFT_PANE_ID" --split-with "file:$RIGHT_PANE_ID" --inspector --output tmp/evidence/files-rust.png
```

For a floating file over the focused chat or file, replace `--split-with` with `--float-with` and supply the same file ID.

For an archived workspace, both clients accept `--tab "archive:$PANE_ID"` with the original **pane** UUID. Choose a local project outside a bot. The renderer selects the archived tab without restoring the workspace. Appearance, size, scale and hiding the sidebar remain available. Drafts, attachments and inspector controls require an active tab.

Choose an open local chat by its session UUID. For a text file already open in a local checkout, pass `--tab "file:$PANE_ID"` in either client. Add `--inspector` to include Files, or `--info` to capture the Info panel for the selected tab. You can also use `--info` with `--bots` and an optional `--thread <uuid>`. Selecting Info again refreshes the workspace details. The inspector opens as a drawer below 960 points. To capture the sidebar as a drawer, use `--size 640x600 --sidebar-drawer`. Use a width below 720 points and omit `--hide-sidebar`, `--inspector`, `--info`, `--models` and `--lightbox`. Omit `--tab` to show New Chat. Options include `--dark`, `--size 1280x820` and `--scale 1` or `--scale 2`. Use `--no-build` for repeated comparisons after changing only the layout dimensions. Use a new PNG path for each frame and keep private chat images out of version control.

Use `--layout tmp/variant.json` with a copy of `apps/desktop/dimensions.json` to compare layouts without changing the running client's settings.

To capture several sizes and appearances from one verified worktree session, repeat `--variant WIDTHxHEIGHT[@1x|@2x][:light|:dark]`. Both clients use the original `--size`, `--scale` and `--dark` for the first PNG. Omitted scale and theme inherit from that first image. Each variation gets its own suffix, such as `picker-620x540-1x-dark.png`.

```sh
node apps/desktop/dev.mjs frame --worktree --projects --output tmp/evidence/picker.png \
  --variant 620x540:dark --variant 1280x820@2x --variant 959x638 --variant 960x638
```

The limit is eight distinct views and 67,108,864 physical pixels in total. Every `--sidebar-drawer` width must be below 720. Use a fresh output name. The clients stage all renders before publishing and verify the connection again before saving each image. A failed render leaves no images. A later verification or filename conflict leaves earlier published images intact and reports how many were saved.

Pass `--timings` to `frame` to print elapsed milliseconds for connection, initialization, settling, rendering, PNG encoding and publication. Settling includes worktree data loads. The breakdown counts readiness checks (`passes`) and window redraws (`draws`) separately. Repeated checks during a pending data request can skip drawing. Layout, focus and the four consecutive ready frames still draw. The report also measures time running GPUI tasks, checking readiness, drawing and waiting between passes. Background requests can overlap these phases. Cargo build time is reported separately.

Use `--rename` with a single local chat or file tab in either client’s worktree frame to inspect the focused Rename Workspace dialog. The renderer verifies the selected name without submitting it. Omit palette, drafts, inspector, drawer, custom layout and other overlaid content.

Use `--palette` in either client's worktree frame to open the real command palette over New Chat, a local chat, a file or the Bots view. Add `--palette-query "side"` to filter the visible results by up to 256 UTF-8 bytes on one line. Search ignores case and common accents, so `viet` finds `Việt` and `strasse` finds `Straße`. The palette includes active local bots and their available portraits, even when you start from Code. The capture waits for the underlying content and never activates a result. Omit draft, thread, drawer, inspector and other overlay options.

For matching New Chat frames in both clients, pass `--harness <id> --model <id>` and optionally `--effort <id>`. Use IDs offered by the worktree server. A missing or ambiguous choice fails the render. Omit all three flags to keep the initial selection.

Use `--worktree --new-project` in either client for the empty Add Project sheet or `--worktree --clone-repository` for the blank Clone Repository form with the URL field focused. Both captures skip folder recommendations, Git access checks, cloning and registration.

Use `--projects` on a New Chat worktree frame in either client to inspect the project chooser. You can supply a draft and a model selection. The picker stays anchored to its button as the composer changes size.

Add `--project "$PROJECT_ID"` to select an available local project by UUID in either client. For a Git project, add `--locations` to inspect the run-location menu. This uses the project’s saved default and creates no worktrees. Open one picker per frame.

If the frame specifies a model, the renderer can inspect only its harness. Add `--models` to open the picker and discover all available harnesses. The renderer checks that the selected option or first available row is visible. You can combine it with a draft or a model choice.

To inspect the selected model’s parameter picker in either client, use `--harness <id> --model <id> --parameters`. The model must offer at least one parameter with choices. Add `--effort <id>` to check a specific reasoning level.

In the app, starred models appear first. Other models keep their provider order. Type `is:recent` in the search field to find recently selected models, optionally followed by a model name.

Use `--bots` for the first active worktree bot. Add `--thread <uuid>` to open a thread linked from its loaded conversation. Both accept window and sidebar options and wait for the conversation and visible artwork. Add `--draft-stdin`, `--attachment <path>`, or both to inspect the compact composer of an active bot. These options require a bot home and cannot be used with `--thread`. An empty roster shows the Bots home unless a thread or draft was requested. This requires a verified local development server. The frame neither marks the chat read nor sends messages. A capture can contain private bot conversations.

In an open text file, press ⌃G to jump to a line. The dialog also accepts `line:column`. Cancel returns to the previous field. To capture the dialog, use `node apps/desktop/dev.mjs frame --worktree --tab "file:$PANE_ID" --go-to-line --output tmp/evidence/line-rust.png`.

To capture Find, pipe a nonblank UTF-8 query of up to 512 bytes without a trailing newline. Use a local chat ID or `--tab "file:$PANE_ID"`. A file capture advances to the first match when available. The query appears in the PNG.

```sh
printf '%s' 'ready' | node apps/desktop/dev.mjs frame --worktree --tab "$SESSION_ID" --find-stdin --output tmp/evidence/find-rust.png
```

To exercise draft layout, pipe up to 16 KiB of UTF-8 text to `frame --draft-stdin` with New Chat, an open local chat or an active bot home. The renderer fills the existing composer and waits for its layout. It does not submit the draft. A capture includes the visible draft text.

```sh
printf 'Compare the layouts\nKeep the sidebar visible' | node apps/desktop/dev.mjs frame --worktree --draft-stdin --output tmp/evidence/draft-rust.png
```

To see the first message and follow-up composer during setup, use `--opening` with `--harness <id> --model <id>` on New Chat. Supply text with `--draft-stdin`, an image with `--attachment <path>`, or both. The renderer keeps the draft in memory. It creates no workspace and sends no messages. Use a separate frame for `--models`.

New Chat accepts one local PNG or JPEG up to 8 MiB. The renderer stages a copy in its temporary profile without uploading it. Add `--lightbox` to an opening image frame to inspect the staged image at the requested display scale. The frame waits for the full preview to finish fitting the viewport. Captures can reveal the image and its filename.

Add `--preview` to a Markdown file frame to exercise the preview toolbar action. The renderer skips embedded image requests. File frames require a regular text file no larger than 128 KiB inside the tab or main chat's verified checkout. Only use trusted development checkouts.

For a conversation, use `--worked "$ITEM_ID"` to expand a visible assistant turn and `--tools` to show individual calls in its groups. Add `--tool-result 3` to expand the third grouped call, counting from one across the groups. Calls without available output count toward the position. Use test data suitable for sharing. Add `--above-bottom 140` to scroll up by 140 logical points after layout. Blood accepts the same options. The distance is clamped at the start of the loaded conversation.

Capture each window at the same size and display scale with matching focus, selections and appearance. Compare original PNG files from the repository root.

```sh
node apps/desktop/compare.mjs --exact swift.png rust.png blood.png
node apps/desktop/compare.mjs --region 269,270,742,215 --displacement swift.png rust.png blood.png
node apps/desktop/compare.mjs --window 1280x820 --region full --region 345,55,864,150 --region 345,692,864,122 --displacement swift.png rust.png blood.png
```

The first file is the reference. The tool decodes sRGB and alpha and reports the number of differing pixels, mean absolute channel difference and maximum channel difference on a 0–255 scale. The optional region is left, top, width and height in physical pixels. For a control, `--displacement` separately reports the closest offset within four pixels of the reference. Positive values indicate movement right or down. The original differences always determine the `--exact` exit status. Window decorations, caret blinks and platform rendering can affect the results.

Repeat `--region` to measure several controls in one pass. Include `--region full` to also check the entire window. Each image is decoded once. Results follow the requested order for each candidate. Only the individual regions get a displacement estimate.

When using logical coordinates, supply the window size with `--window`. The tool checks the aspect ratio and scales the region boundaries to the capture resolution. It compares the original pixels and reports physical pixel coordinates. All captures must still have identical dimensions.

Use separate profiles pointed at the same development machine. Compare the same chat, window size, theme and display scale. Avoid simultaneous writes to the same session.

1. Open a Swift-created chat from the sidebar. Compare its history, code formatting, scroll position, and composer controls.
2. Create a scratch chat in Rust, select an authenticated model and send a short prompt. Check message ordering and completion in both clients. Reopen the chat after relaunch.
3. Open the new tab picker, then a terminal and a file pane. Check split focus, resize, close and reopen. Verify changes through the inspector.
4. Disconnect and reconnect. Check drafts, missing or duplicated events and pane selection. Cancel an archive, then archive and restore a disposable workspace.
5. Compare keyboard handling, accessibility labels, dark mode, and scaling on each native host. A cross-compile alone cannot verify these.

This is a development client. Feature and visual parity with Swift have not been established.

## Alpha coverage and limits

The default build includes the workspace sidebar, split panes, chat, transcript, project and worktree creation, files and Git inspector, terminal, embedded browser, Bots, account and machine views, settings, and notifications. Use the command palette in the sidebar to see available actions. On Linux, the browser needs WebKitGTK 4.1 version 2.42 or newer. Browser pages are embedded on X11 and open in a companion window on native Wayland.

- Use Help → Show Setup to check local harnesses, projects and models. During startup, the client retries interrupted setup checks for up to 15 seconds. Signing in to Claude Code from setup uses this machine’s accounts and refreshes its models. Settings → Harnesses still manages shared Claude Code accounts.
- To exercise account sign-in in a debug build, set `CODEVISOR_DESKTOP_CLOUD` to your development Cloud URL. The launcher registers a worktree-specific callback scheme on macOS. On Windows and Linux, use the sign-in link setting to register the current profile.
- Direct server connections work independently of account sign-in. Enable `--features relay` to connect to a Cloud machine using its pinned identity. Use the worktree Cloud for testing.
- For Computer Use on a Mac, grant Accessibility to the Codevisor app running that chat. Screen Recording is needed to see windows and may require restarting the host app. Rust can open this Mac’s privacy settings, but it cannot read the host app’s permissions. Retry Action asks the host to try once more after you confirm. For a remote Mac, finish setup there.
- In Settings → Projects, a Git repository can have a checkout on several machines. The desktop remembers previously verified checkouts for the current account. A saved base branch or run location waits for disconnected machines, including across a restart. Reconnect both machines to apply the change, or use Cancel Sync on the project. If a checkout has changed independently, review the machine rows before applying defaults again.
- In Bots, select Connect to reopen a saved conversation on a verified Cloud machine. A saved sandbox bot requires a matching workspace on its host. Choose Wake & Connect to resume a paused sandbox. Switching to another conversation cancels automatic navigation. A wake request already sent to the provider may still finish.
- In New Chat, choose a sandbox profile from the machine picker. If its host is offline, connect it without losing the draft. A private repository may require Git sign-in on the host. New Chat remembers a verified destination for that account. Reopening the app does not start a sandbox.
- Hover over a workspace or tab for quick actions. Right-click a row to see its available commands without selecting it. The menu shows shortcuts that apply to that row. A selected row keeps its selection color under the pointer. On a writable connection, **Mark as Read** and **Mark as Unread** apply to the chat that supplies the workspace’s activity or to the specific chat tab you clicked. An unread error still offers **Mark as Read** when a different status is visible.
- On macOS, right-click or Control-click to open the native sidebar menu. Hold Option while opening it for additional commands, including **New Tab** on a workspace, **Rename Chat…** on a side chat and **Keep Tab** on a temporary file. Actions apply to the row you clicked, even when another tab has focus.
- Right-click the workspace list and choose Grouping to override the automatic layout. A verified local connection can use the server’s machine list to select Machine grouping before a second desktop connects. This check does not connect to peers or add workspace rows. An explicit choice in the desktop profile takes precedence.
- When grouping by machine, workspaces in verified sandboxes appear under their profile. A profile heading can start a fresh chat on its connected host. Unverified guests stay separate.
- With the relay feature enabled, open a running Cloud sandbox from Settings → Sandboxes. Standalone Linux runners use the sandbox’s single checkout and Codex account. They support text prompts, queues, questions, files, Git and terminal tabs. File and terminal tab layout stays on this device. For a failed first message, retry the existing attempt or use Start over to keep the text for a new chat.
- If the Cloud connection drops while you’re viewing a regular chat on an approved machine, you can keep typing and choose Send When Connected. Files that finished uploading stay attached. Remove individual files before sending or cancel a waiting message. For a draft with an unfinished upload or a goal, reopen the chat to resume editing.
- A paused sandbox can offer to wake and return to your chat. The client checks the account, machine, workspace and project before handing off a message. A missing registration or changed machine key requires reconnecting separately.
- If the connection drops while you’re viewing a runner chat, the app looks for that chat on the same sandbox. If Cloud replaces the machine, review the change and choose Reconnect and Resume to return. Opening the chat may resume interrupted work. Choose another connection or press Escape to stop waiting.
- For voice calls, screen sharing and the simulator, use `node apps/desktop/dev.mjs run --features relay,screen,voice`. This pulls in the WebRTC and media stacks and requires compatible server features. These are experimental paths.
- In a Desktop tab, open Machine Settings and turn on Play this machine’s sound to hear remote audio. Choose a volume and click Done. Sound starts off on every new connection. VNC desktops show this option only when the host advertises `vnc-audio-v1`.
- While you control the remote desktop, its pointer shape follows your mouse inside the picture on macOS, Windows and Linux X11. Move off the picture or press Ctrl+Alt+Esc to restore the local pointer. Native Wayland keeps the system pointer.
- While controlling a desktop, use Clipboard to send or get text once. On supported connections, choose Use Shared Clipboard… and review the prompt to share new plain text up to 64 KiB in both directions. Sharing pauses when you leave. Taking control again can transfer text copied in other apps. Choose Stop Sharing Clipboard before copying sensitive material. Wayland supports manual transfer.
- The Code sidebar and command palette combine workspaces from approved machines. With multiple machines, the sidebar groups by machine until you choose a grouping. New Chat on a project heading uses a checkout of that project. Direct connections outside the approved set keep independent sidebars.
- The Rust profile remembers up to 256 active workspaces and 64 recent archives per verified remote machine, across up to 16 machines. Select a disconnected entry in Archived to reconnect and view it. Restoring the workspace takes a separate action. Signing out clears the saved lists.
- Code and Bots each remember their last selection in the profile. Switching modes or reopening the client restores an existing workspace without creating missing panes. Direct connections keep separate selections. A saved relay destination cannot grant access to a machine.
- When you send the first message, the draft appears in the Code sidebar and workspace search while setup or delivery is pending. New Chat starts a separate draft. Reopen an interrupted draft to review it and retry. Discard removes the local draft and its staged files. It leaves any existing server chat, workspace or sandbox in place.
- While a machine or harness updates, affected chats keep new messages on this device. Cancel Send removes a waiting message or returns a first message to the composer. If you stay connected, delivery resumes when the update releases the chat. After relaunch, review and retry interrupted sends yourself.
- Layouts and drafts persist in the Rust profile. New Chat, side chats and existing conversations keep separate drafts for each connection and server installation. If an older New Chat draft could belong to more than one connection, use Recover Previous Draft on the intended connection. Standalone runner drafts and pending messages follow the verified Cloud account and sandbox when its device changes.
- Harness sign-in notices appear in the app when you connect or when an account changes. The profile remembers recent notice IDs for each machine installation. Changes to screen sharing refresh the open Desktop inspector and chat preview controls while you work.
- The desktop saves outgoing messages for servers with an instance ID. Restored messages wait for an explicit retry. An earlier failed upload leaves the composer free for a new message. After restart, a staged copy can be previewed before sending. If the copy is missing, choose the file again and confirm before uploading.
- Drag a file from the Files inspector into a chat to attach a copy. An existing chat on another machine asks before uploading. To paste a path without running a command, drag a file or folder into a writable terminal on the same connection.
- In Files, right-click a folder and choose Search in Folder. In an Open File tab, select the folder directly. Browse its contents or type after the folder prefix to search within it. Clear the search to return to the whole workspace. Incomplete results distinguish skipped folders from the search limit.
- In an open file tab, choose **File Actions** for Download, Save As…, Copy and Share… when available. The same menu groups editing, Find, display and workspace commands below the transfer actions.
- In Files, Download copies selected files and folders to the system Downloads folder. If a name already exists, the copy gets a number. Use Save As, Save Archive As or Save to Folder to choose a location. Folders saved through these options are tar archives.
- Drag files and folders out of Files to apps that accept file promises on macOS or local file drops on Linux X11. Keep the machine connected until the copy finishes. On X11, the receiver gets a private temporary copy after you release the mouse. Copies share a 1 GiB budget and expire after two minutes or when you quit. Use Download or Save As for a lasting copy, including on Windows and native Wayland.
- Direct downloads and drag-out support up to 512 MiB and 10,000 entries per item. For larger items, links or special files, use the save options.
- Reopen Closed Pane restores the most recently closed pane in this workspace. The client keeps up to 20 entries per workspace while connected. You can reopen a read-only subagent viewer or recover a side chat with unsent text and files even if setup was interrupted. When a clean file disappears from disk, the closed tab stays in this history. Reopening it restores the tab without recreating the file. Empty placeholders are skipped.
- When you reopen an ordinary chat, recent text may appear while the latest messages load. The client remembers your reading position and can load up to eight earlier pages to find the same message. Sending a message or choosing Scroll to Bottom resumes following new replies.
- The app keeps read-only previews and reading positions in memory for up to 16 chats per verified connection, including archived workspace chats and active bots. Bot previews contain only delivered conversation text. Switching chat types discards the old preview. Disconnecting clears that connection’s in-memory entries.
- **Settings → General → Save chat previews** optionally keeps encrypted text excerpts across restarts. It starts off. Each profile can keep up to 64 previews within 4 MiB of text and metadata. Entries expire after 30 days without access. Reading positions, attachments and tool output stay out of the saved previews.
- Saved previews require the same verified worktree, remembered server or approved non-sandbox Cloud machine. If the system credential store is unavailable, Settings shows that the app is using memory only. On macOS a rebuilt development app can lose access to the previous build’s key. Turn saving off and on to start fresh. Turning it off, signing out or deleting app data clears saved previews and their key.
- Reconnecting a terminal sends pending keystrokes only to the same shell. If another client replaces that shell, choose Connect to Replacement to start a fresh view. Installer output in Settings is read-only. Closing a Settings terminal leaves the underlying operation running.
- Each archived workspace occupies one sidebar row. Use Command-1 through Command-9 or the Next Tab and Previous Tab commands to switch between its tabs. Choose Restore in the sidebar or search for Restore Workspace in the command palette to reopen the workspace. Terminals stay stopped while archived. Open the command palette from a terminal with Cmd+Shift+K on macOS or Ctrl+Shift+P on Linux and Windows. Help → Keyboard Shortcuts also works before connecting.
- If someone starts a side chat elsewhere, review your unsent text and attachments in the active chat. The app checks the working turn before confirmation and again before cancellation. The server still handles cancellation at the session level.
- To check a page at another size, choose Toggle Responsive View in the Browser menu or use the phone and monitor icon. Pick a preset or enter dimensions in CSS pixels and press Enter. Rotate switches orientation. Reset restores your previous zoom. This uses the native desktop browser. It fits the layout to the available space without emulating a mobile user agent, touch screen or a specific pixel density.
- Under memory pressure, the client can unload inactive browser tabs, starting with the oldest. You can also use Unload Inactive Browser Tabs in the Browser menu or command palette. Selecting an unloaded tab reloads its address. The client skips pages with signs of work in progress, including edited fields, playback, scrolling and navigation history. Save important work first because a website can keep other changes in memory.
- Returning to a text tab checks for changes on the machine. If another edit conflicts with yours, press F6 in the editor to focus Review Changes, then Return. Use the arrow keys or Page Up and Page Down to read both versions. Escape cancels the review without discarding either copy.
- Editor backups and browser storage follow the verified server installation and connection. After upgrading, browser tabs start with fresh site data. If an editor backup from an older build lacks an installation identity, use Save a Copy to recover its text to a new local file. Review the copy before replacing the workspace file.
- Delete App Data clears browser stores owned by this profile. Moving or copying a profile does not grant it permission to erase stores from the original location. Unmatched records stay under a separate `store-recovery-*` directory.
- Workspace sections and workspace ordering sync through the server. Pins, row details and grouping are stored in the profile and can sync with a verified local development or bundled server. Project order uses the same keys as Swift, with machine-specific ordering kept locally for duplicate project IDs. Native menus, keyboard shortcuts, accessibility, browser downloads, plug-in behavior, media previews and system integrations need further comparison with Swift.
- The file editor highlights drafts up to 512 KiB using the same 22 languages and GitHub light and dark themes as Swift. Larger files and unsupported formats keep the editor’s built-in highlighting where available. Wrap Lines keeps the visible caret or the first visible line in place when space permits.
- Select a linked workspace document in chat to preview it. Choose Edit to change a writable text file. The preview and file tabs share edits and save conflicts. Copying a message with quotes preserves links to the original passages when you paste into the same chat.
- HTML previews in the editor and chat viewer render the current text with inline CSS and embedded PNG, JPEG and WebP images. They use a private webview on macOS, supported Linux X11 systems and Windows with a compatible WebView2 runtime. Follow in-page links to jump to a heading. Clicking a relative file link in a workspace document can open another file, including a specific line such as `notes.txt#L12`. Saved attachments cannot open workspace paths. Scripts and automatic loads of other files or websites stay disabled. Wayland and systems without a compatible isolated view show a simplified text layout. If the native preview fails to open, choose Retry or edit the source to try again. On macOS, File Actions and the command palette keep the loaded page visible and block interaction with it until you dismiss them. Use Show Source or Show Editor for large or complex files.
- Open a self-contained GLB, glTF, OBJ, STL, PLY, FBX, USD, USDA, USDC, USDZ or 3MF file up to 32 MiB in Files or chat. Drag to rotate, scroll to zoom and double-click to reset the view. External materials, neighboring files and network resources stay unavailable.
- In a chat, open Mark Up on a 3D model. Choose Move Model to adjust the view while your marks stay in place. Select a drawing tool to continue marking up the new angle. Add to Chat attaches the current view and your marks as a separate PNG.
- The interactive viewer uses WebGL in a private webview and shares the Swift client’s model loaders. Install workspace dependencies with `bun install` before building. For a separate container build, run `node apps/desktop/crates/browser/src/model/build.mjs <output.js>` in that checkout and set `CODEVISOR_DESKTOP_MODEL_SCRIPT` to the absolute path of that bundle inside the build container.
- When an isolated WebGL view is unavailable, Basic 3D view renders static OBJ, STL, PLY and single-buffer GLB or glTF geometry locally. It supports rotation, zoom, reset and markup, with vertex colors and simple shading. It skips textures and animation. Complex scenes, including models above 450,000 vertices or 150,000 triangles, may require the WebGL viewer.
- New Chat, draft attachments and chat messages show 3D thumbnails using the basic renderer for supported models up to 4 MiB. Select the attachment to load its interactive preview.
- Use **+ → Photos** or **+ → Files** to attach a local file. Local JPEG, PNG and still WebP thumbnails accept up to 24 MiB, 8192 pixels per side and 32 megapixels, subject to a memory limit. Uploads use the original bytes. Names longer than 210 UTF-8 bytes are shortened for the server.
- Select an attachment in New Chat or an existing chat to open the viewer. Use Add to Chat after marking up an image or PDF page to attach a separate PNG.
- Choose Mark Up on a video to pause playback and annotate the current frame. Scrub the timeline while keeping your marks. Add to Chat attaches a PNG named with the frame time. On Linux X11 and Windows, frame capture requires an embedded player that can decode the video and read its pixels. macOS also supports Previous Frame and Next Frame.
- Linux and Windows preview PDF pages in a separate process with time and memory limits. The preview accepts PDFs up to 32 MiB and 10,000 pages. Use Open in System Viewer for complex, locked or larger documents. Video playback depends on installed codecs. Native Wayland uses the system player.
- In a text editor, open the command palette with Command-K on macOS or Ctrl-Shift-P on Linux and Windows. Toggle a supported document preview with Command-Shift-P on macOS or Ctrl-Shift-M on Linux and Windows.
- Open Settings with Command-comma on macOS or Ctrl-comma on Linux and Windows. General, Notifications and Shortcuts work before connecting. After a connection is established, machine pages use its approved routes. Closing the main window on macOS keeps the app running. Use Command-Q to quit.
- Server-driven window and pane controls currently require macOS. The shared client-control API has no Linux or Windows client kind.
- This client has its own local settings. It has no auto-updater or production startup integration. The Swift clients remain the reference for interaction and appearance.

## Terminal shortcuts

When running through the development launcher, put [Ghostty keybindings](https://ghostty.org/docs/config/keybind) in `ghostty/config` or `ghostty/config.ghostty` inside the printed Rust profile directory. The second file takes precedence. Use Terminal → Reload Ghostty Configuration to update open terminals.

```ini
keybind = performable:ctrl+c=copy_to_clipboard
keybind = alt+left=esc:b
keybind = ctrl+shift+y=text:\x15
keybind = f8=scroll_to_top
keybind = f9=scroll_to_bottom
keybind = ctrl+g>t=scroll_to_top
keybind = ctrl+g>b=scroll_to_bottom
keybind = ctrl+g>escape=ignore
```

The first example copies a selection when there is one. Otherwise Ctrl+C reaches the shell. The third sends Ctrl+U. Only use configuration you trust since mapped keys can send input to the connected machine.

The Rust client supports individual key combinations and sequences for text, ESC and CSI input, selection, clipboard, scrolling, prompt navigation, font size, clear and reload. Codevisor's window, pane, palette and built-in editing shortcuts take precedence. `unbind` and `clear` apply to the terminal mappings. Multiline text uses the same safeguards as paste.

Separate sequence steps with `>`. The example above waits after Ctrl+G. Press T for the top, B for the bottom or Escape to discard the sequence. An unmatched key sends the buffered keys and the unmatched key to the shell. Use `end_key_sequence` to send only the buffered keys or finish with `catch_all=ignore` to discard unknown combinations. Focus changes and configuration reloads cancel pending sequences.

Use a named key table to give the same keys a different meaning in one terminal. In this example, F10 enters a navigation mode. Press J or K to scroll, Escape to leave or T to go to the top and leave in one step.

```ini
keybind = f10=activate_key_table:nav
keybind = nav/j=scroll_page_lines:1
keybind = nav/k=scroll_page_lines:-1
keybind = nav/escape=deactivate_key_table
keybind = nav/t=scroll_to_top
keybind = chain=deactivate_key_table
```

Use `activate_key_table_once:nav` for a single matching shortcut. Tables search from the innermost to the outermost, then fall back to the default bindings. Changing focus keeps the table active. Reloading the configuration or reconnecting clears it. `chain=` adds an action to the previous binding. `unconsumed:` also passes the original keystrokes to the shell.

The client accepts 512 bindings across up to 128 named tables, with eight active tables per terminal, 32 steps per sequence and 32 actions per binding. Global and all-terminal shortcuts are unsupported.

## Local verification

For a local regression run with the default app features, use the commands below. The last command reads from the running worktree server.

```sh
node apps/desktop/dev.mjs test --locked --workspace --exclude desktop-voice --exclude desktop-screen --exclude desktop-relay
node apps/desktop/dev.mjs test --locked -p desktop-core --test development -- --ignored
```

To exercise thread history, use a disposable bot whose newest transcript item follows a thread event. The test reads the latest item, pages back to the event and opens its read-only thread on the same worktree server.

```sh
CODEVISOR_DESKTOP_TEST_SESSION='bot-session-id' node apps/desktop/dev.mjs test --locked -p desktop-transcript --lib -- --ignored loads_worktree_bot_thread_from_an_earlier_activity_page
```

The terminal regression test starts and stops two disposable shells with a unique key on the running worktree server. It checks that closing an old pane leaves the replacement shell available. It sends no shell commands.

```sh
CODEVISOR_DESKTOP_TEST_TERMINAL=1 node apps/desktop/dev.mjs test --locked -p desktop-terminal --lib -- --ignored stale_terminal_cannot_close_a_replacement_shell
```

To check the host and Cloud sandbox inventories, register this checkout’s server with the local development account and point the command at its development Cloud port. This uses a temporary login, makes no sandbox changes and signs the test login out.

```sh
CODEVISOR_DESKTOP_TEST_CLOUD_PORT="$CLOUD_PORT" node apps/desktop/dev.mjs test --locked -p desktop-machines --lib -- --ignored sandbox_inventories_exclude
```

To test session expiry, point the following command at a disposable worktree Cloud port. It creates a development login, checks the session, signs it out and checks the expired session.

```sh
CODEVISOR_DESKTOP_TEST_CLOUD_PORT="$CLOUD_PORT" node apps/desktop/dev.mjs test --locked -p desktop-settings --lib -- --ignored local_cloud_expiry
```

## Runtime and native integration

GPUI owns the UI thread. Enter the Tokio runtime for I/O and only block on shutdown after GPUI returns. Running the event loop inside one Tokio task exhausts its cooperative polling budget and can leave the window spinning while it waits for ready events.

On X11 the Linux browser uses a child window. Unmap and flush it before dropping the last GTK event pump. On macOS, the native browser and download bridges return retained objects. Release each exactly once, including on cancellation. Copy borrowed strings during callbacks, keep UI objects on the main thread, and complete each native download decision once. On Windows the WebRTC archive uses the static MSVC runtime, so keep the client and its native dependencies on the same runtime.

Use disposable profiles for sign-in tests. Keep credentials, signed URLs and response bodies out of diagnostic output. Approving a device can claim the code even on a GET request. Only initiate the request after an explicit user decision.
