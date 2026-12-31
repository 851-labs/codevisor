# Codevisor Blood development client

This experimental native desktop client uses Blood. On macOS it uses [Giftapfel](https://github.com/851-labs/giftapfel) for the window, renderer, controls and appearance. It runs independently of the shipping clients. The Mac build targets Apple silicon with Blood 0.0.26. Windows and Linux keep the portable UI on 0.0.24.

## Standalone preview

Download the Mac or Windows archive on the [Blood preview release](https://github.com/851-labs/codevisor/releases?q=blood-preview-&expanded=true). This offline build includes a sample workspace and simulated replies. It runs without a server, an account, Node or the Blood compiler. Changes disappear when you quit.

- On Apple silicon, unzip and open **Codevisor Blood**. Requires macOS 15 or newer.
- On x64 Windows, extract the whole ZIP, then launch **Codevisor Blood.exe**. This build is unsigned. Install the [Microsoft Visual C++ x64 runtime](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist) if required.

In **Files**, expand **Docs** and **Fixtures**. Open **Guides** inside **Docs**, then select a read-only sample. Use Left and Right on a folder to collapse and expand it.

Send **table** in Theme Switcher to compare the Blood and Swift files. Click a file name to see its source. In a narrow window, scroll sideways or use Shift and the mouse wheel to see more columns. Find in Chat brings the matching cell into view.

Send **question** to try a three-page design question with single choices, checkboxes and a text answer. Send **progress** in Theme Switcher to watch a simulated three-step plan, then expand the completed activity. Send **tests** for a shorter run. Send **stream** to see words arrive progressively. In the preview, use **Stop** to interrupt a reply while keeping your next draft. Send **Swift** to the Theme Switcher chat to compare the highlighted code block with its read-only `Theme.swift` file. Choose **+** to attach a sample photo or text file. Pick Photos twice for a sunset and a moonlit scene. Click either photo before or after Send to zoom and page between them. Samples stay in memory, with no file picker or upload.

Open **Media** in the inspector to see the latest 60 photos sent across the workspace’s chats. Click a tile or press Return to open it. Use Left and Right to page through photos and Escape to return to the original tile.

Try both local models in New Chat or open Sunbeam and Nightjar’s thread under Bots. The offline mascots are bundled with the client. Run `node apps/blood/generate-preview-mascots.mjs` after building the bot-mascot package to regenerate them. The model and reasoning choices demonstrate the controls. Replies are scripted. To try the same entry point from source, run `node apps/blood/dev.mjs preview --dev`. See [building and publishing a preview](ci/README.md) for the release checks, limitations and SHA-256 verification.

See the [motion reference](motion/README.md) for the Swift timings and interaction states used for comparison.

For developer-only samples, offscreen frames, and Swift comparisons, see [Blood visual checks](parity/README.md#developer-ui-gallery).

## Start the client

Use [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26) on Apple silicon Macs. Windows and Linux use [Blood 0.0.24](https://github.com/anomalyco/blood/releases/tag/v0.0.24). Put the compiler on your PATH or set `BLOOD_BIN` to its absolute path. Use a cache outside the checkout.

The Mac launcher downloads the pinned Giftapfel source on first use and verifies its SHA-256 digest. It assembles a workspace under `tmp/blood` with Giftapfel’s UI, controls, theme, lockfile and the matching Blood desktop dialogs. The installed app and the preview use the same Mac sources. Portable builds use the package and lockfile in this directory. All builds compile with frozen dependencies.

Build from the full checkout. The macOS and Linux builds also use `cc`, a C++17 compiler (`c++`) and `ar` to link Blood’s syntax highlighter. The first build or test compiles the bundled Tree-sitter grammars into `tmp/blood/syntax`. Later runs reuse them until the inputs change.

```sh
if [ "$(uname)" != Darwin ]; then (cd apps/blood && "${BLOOD_BIN:-blood}" pkg fetch); fi
node apps/blood/dev.mjs run
```

On Windows, use a Visual Studio 2022 or newer x64 Developer PowerShell with the Windows SDK, MSVC (`cl.exe` for C++), LLVM 18 or newer (`clang` for the C grammars), `lib.exe`, `editbin.exe` and Node 24 on PATH. Set `BLOOD_BIN` to the full path of `blood.exe` and run the following from the checkout root.

```powershell
$env:BLOOD_CPU = "x86-64"
Push-Location apps/blood
try { & $env:BLOOD_BIN pkg fetch } finally { Pop-Location }
node apps/blood/dev.mjs build
node apps/blood/dev.mjs run --no-build
```

Windows puts its native caption hit areas on the right of the Blood toolbar, with the sidebar controls at the left edge. Linux uses the desktop’s standard window decorations. macOS reserves the leading corner for the traffic lights. Windows and Linux display Ctrl and Alt shortcuts. The secondary modifier appears as Win on Windows and Super on Linux. The Windows build links the same native syntax libraries as macOS. To check an offline launch on an unlocked test desktop, run `powershell.exe -NoProfile -File apps/blood/windows-smoke.ps1 -Settings -OutputDirectory "$env:TEMP\blood-smoke-01"` with a new output folder. It types a sample draft, filters commands, toggles the sidebar, checks the titlebar hit target and captures only the test windows.

The Blood 0.0.24 dependency verifier rejects Windows SDK compiler intrinsics. The Windows build and test commands stage a temporary local workspace with the 11 locked packages. They check the compiler version, lockfile and SHA-256 digest of the complete SDK tree before allowing native code to compile. Blood treats local packages as trusted and does not enforce the external callback allowlist in this workspace. For `test`, the temporary workspace omits the upstream SDK’s private test batches and their unlocked `verify` test dependency. All Codevisor tests remain included. Review any dependency change before updating the pinned digests in `windows-build.mjs`. The shared package cache and checked-in manifest remain unchanged.

The default launch opens an offline New Chat window. The build goes to `tmp/blood/build`. On macOS the development bundle identity is specific to this checkout.

The preview and connected client highlight code on a dedicated thread. If the system cannot start that thread, code stays readable in plain text. Development launches that need a worktree or preferences reader exit with code 6 if the reader thread cannot start. The standalone preview keeps its demo data in memory and has no reader.

For Linux use Clang 19 or newer, the shared [wgpu-native v29.0.1.1](https://github.com/gfx-rs/wgpu-native/releases/tag/v29.0.1.1) library and Vulkan. The [Ubuntu job](../../.github/workflows/release-blood.yml) lists the system dependencies. Install the GPU headers in `/usr/local/include/webgpu` and the matching shared library under `/usr/local/lib` before the first build. The Linux client uses the native half-float shader when supported and decodes packed halves in WGSL if the driver rejects that operation. Preview builds need the shared library at runtime.

The System theme follows the macOS or Windows app appearance. Linux uses the `GTK_THEME` environment override when available. Pass `--light` or `--dark` to `run` to fix the appearance for that launch.

For a comparison against Swift, start `bun run dev` in the checkout. In another terminal, run the following command.

```sh
node apps/blood/dev.mjs run --worktree
```

For quicker rebuilds during development, add `--dev` to `build`, `run` or `frame`. This uses Blood’s unoptimized compiler mode. It shares the syntax libraries and keeps a separate binary in `tmp/blood/build-dev`. The default build stays optimized.

Use `--no-build` to reuse the binary for the chosen mode when only the worktree server or JavaScript reader has changed.

```sh
node apps/blood/dev.mjs build --dev
node apps/blood/dev.mjs frame --dev --no-build --settings --output tmp/evidence/settings-dev.png
```

The launcher reads the checkout's server port record and verifies the local process, boot, health and machine identity. It requests navigation and workspace sections and starts model discovery in the background. You can navigate while the picker loads or type a search before the models arrive. Reopen the picker to retry a failed lookup.

Selecting an eligible chat rechecks the current route and requests that session's latest page. The reader passes bounded text and image previews to the UI over private process pipes. It shows attachments on user messages and verified files and images on completed assistant replies, even when a reply has no text. It omits live generation, tool results and attributed messages from the initial page. Each image request rechecks the chat, message and attachment. The default worktree connection is read-only.

Blood verifies complete public answers before displaying them. When the server returns a preview, Blood loads and checks the remaining text in chunks for completed answers up to 131,072 UTF-16 code units. For a verified preview above that limit, Blood displays **Response too large to display** and skips the remaining chunks. Each displayed page has a 64 KiB text budget. Longer answers can be shortened at a character boundary and marked as truncated. If an earlier page fails to load, choose **Retry earlier messages** at the same point. The reader withholds incomplete resources and conflicting snapshots. Interactive chats show verified final answers as they grow. When an agent omits the phase, Blood shows a provisional answer only if the latest public message update matches the current turn, revision and text. A later tool call can replace the preview with progress. Above 8 KiB a live revision needs both a matching text resource and an aligned conversation snapshot.

Expand **Archived** to browse projects on this Mac and connected computers, ten at a time. The list includes up to 128 recent archived workspaces per machine and 64 tabs per workspace. Archived projects on other computers show the machine name. Select a row for its main tab, then use Command-1 through Command-9 or search for a tab in Command-K. Chat history is read-only even with `--live`. Terminals stay stopped and other files remain closed. Blood rechecks the archive and machine when opening a tab.

Use `node apps/blood/dev.mjs frame --worktree --tab "archive:$PANE_ID" --output tmp/evidence/archive-blood.png` to capture an archived tab. The identifier is the original pane UUID. Use `run` in place of `frame` and omit the output flag to open it interactively.

Select Bots to browse this worktree’s local conversations. Choose an active bot to start typing in its Message field. While the bot sidebar is visible, previews, activity and unread dots refresh in place. Use ⌘R to reload the list after adding, moving or archiving bots elsewhere. Use ⌘⌥↑ or ⌘⌥↓ to change conversations and ⌘R or Refresh Bots in the command palette to reload the list and selected conversation. Blood opens the latest 32 delivered messages with quotes and attachments. You can open files from active conversations using the same viewer as workspace chats. Choose **Load earlier messages** at the top to read older messages without losing your draft. Select a thread summary to read the exchange, then use Back or Escape to return. Threads support the same paging control. While a thread is visible, Blood checks for new messages every three seconds and keeps earlier pages when the history overlaps. Each conversation or thread can show up to 512 messages within the 1 MiB reader limit. Each active home keeps its own Message draft and staged files until you quit. Threads and archived bots are read-only. Switching back to Code restores your previous workspace and draft.

While a bot works, its mascot appears beside **Thinking…** in the conversation. **Typing…** indicates a public reply in progress. Reduce Motion keeps the label still. Bots without a mascot use three dots.

Assistant replies support headings, paragraphs, lists, blockquotes, dividers, bold, italic, strikethrough, inline code and fenced code. Code blocks inside quotes keep syntax highlighting, Find and Copy. Copy excludes the quote markers. Italic uses the registered macOS system font. Nested emphasis is limited, and marked-up lines over 16 KiB fall back to plain text.

Scroll sideways within a code block to read long lines. Find in chat can reveal matches beyond the right edge. Copy always includes the full block without its fences. On macOS, Windows and Linux, labeled reply blocks use the editor’s Tree-sitter queries and themes. The active conversation and its companion share a budget of 32 blocks and 64 KiB. Other blocks use basic coloring or plain text.

Select an agent in the activity timeline to inspect its instructions, progress, tool groups, and result in a split. Right-click to open it in a new tab instead. Open a nested agent from its parent’s timeline and use the parent control to go back. These transcripts are read-only.

While a verified chat is working, Blood shows recent public progress notes, tool categories and the current plan step when available. The progress display in both connection modes is read-only. It uses a bounded read of the latest activity for that reply revision. If the details are unavailable or change mid-read, the chat can continue with its Working label. Commands, tool inputs and results stay out of live progress.

Select a Worked disclosure to load public progress notes and tool summaries. Select a tool group to see individual actions. This view uses the most recent page of activity, capped at 64 entries, and skips partial commentary. If there is no separate activity the disclosure disappears after loading.

Select an action with a disclosure arrow to read its text output inline. Blood checks the turn revision and the specific call again before showing the result. The panel displays up to 8 KiB or 100 lines and marks shortened results. Copy takes the displayed text. Up to 16 results stay open. Closing the group or switching chats drops its results. Private, mixed and incomplete results and source text over 64 KiB are excluded. Plugin cards show the plugin and tool names without starting a plugin.

Workspace chats scroll behind the title bar and composer. In a split, each chat scrolls behind its own header and composer. Scrolling over an inactive chat leaves keyboard focus where it was. Click its composer to switch panes. The last message clears a growing draft, attachments and the link bar. In a short stacked pane, the composer tightens its spacing and link actions can move to the header. On macOS these surfaces use Blood’s Metal backdrop blur. Other platforms use a stronger tint.

In an empty workspace chat composer, press Up to recall your last prompt. Keep pressing Up or Down to move through prompts in the loaded history. Down past the newest prompt returns to an empty draft. For multiline text, recall works from the first or last visible line of the prompt. Typing or attaching a file ends recall. Only the prompt text is restored. Verified quotes come back as plain text. Prompts containing unavailable quote excerpts are skipped.

Workspace chats open at the latest message. Scroll toward the top to load earlier messages in batches of up to 16. If a request fails, choose **Retry earlier messages**. Find searches the loaded conversation. The client remembers up to 16 reading positions and keeps recently viewed history in memory, with an estimated 8 MiB budget for inactive chats. Going Back checks the latest page before restoring earlier messages. A change of session or a gap in the available history can reset the view to the latest page.

On Mac, drag through prompts and completed replies to select text. Double-click a word, triple-click a paragraph or Shift-click to extend the selection. With a selection active, press ⌘A to select the loaded messages, ⌘C to copy or Escape to clear. Right-click inside a selection to copy it, or elsewhere in a message to copy the whole message. Copy keeps messages in reading order with a blank line between them. It preserves literal prompt text, visible link and quote labels, tabs between table cells and code without fences.

In an interactive Mac workspace chat, select text and choose **Add to Chat** or use the selection’s context menu. Each message contributes a separate quote with its own source. Remove a quote with × or send the excerpts with or without a comment. You can also queue them or steer an active reply. Select up to eight excerpts totaling 4 KiB. The entire selection must fit, including existing quotes. Quotes and their source references count toward the 24,000-byte prompt limit. Blood verifies each excerpt again before sending. If a source changes, restore the draft and select the passage again.

Select a quote badge to reveal its source when that message is loaded. The jump highlights matching words in the rendered transcript and scrolls long code blocks horizontally when necessary. The highlight holds for 1.6 seconds and fades over 900 ms. Reduce Motion skips the fade. Both current and legacy Swift quotes are supported. The reader uses up to 4 KiB per page for excerpts that differ from their badge labels. If it cannot verify an excerpt, the badge can still open its source message. Badges without a unique earlier source stay visible without a jump action. Earlier pages can add new jump targets without changing the text of an existing message.

Click a relative Markdown link in a chat to preview a text file in the same verified checkout. Line links such as `Guide.md#L42` start with four lines of context when available. Scroll up to see earlier lines in the editor. In a plain preview, choose Show previous lines. Other links let you copy their target. The reader makes no automatic requests for linked documents or websites.

On an interactive Mac, click an HTTP or HTTPS link in a reply or Markdown preview to check its address. The globe opens your default browser. The new tab button opens a private tab in the current workspace when space and layout allow. Blood saves only the site origin in the tab details. You can still copy a link without visiting it, including in read-only mode.

The docked Mac sidebar draws over a native glass view. Metal premultiplies in linear light and encodes to sRGB. The window compositor expects premultiplied sRGB, so `WindowBackdrop.tint` accounts for the order of those steps. Check both appearances in a real window when changing this tint. Headless captures, compact drawers, and windows with Reduce Transparency use a different background.

On macOS, development builds, packaged apps, and offscreen captures use the Metal renderer supplied by Giftapfel’s `ui` package. Preview CI renders both the workspace and Playground before signing.

Press Command-K to search commands, workspaces and active local bots. Type a command, section, workspace, project or bot name. Search ignores case and common accents, so `viet` finds `Việt` and `strasse` finds `Straße`. Use the arrow keys or Control-N/J and Control-P/K to move. Home and End jump to the first and last results. Shift-Tab from the search field wraps to the last result. Tab from there returns to search. Press Return to choose or use a visible command’s shortcut. Escape or a second Command-K dismisses the palette. Opening a workspace returns to its last visited tab in this window.

Choose New Bot… in the command palette, or New Bot in Bots, to draft a local bot. The sidebar switches to Bots and restores the most recent available conversation. Cancel leaves you in Bots. Switch back to Code to resume your draft. Enter a name, select a model and adjust the settings it offers. Click the portrait to change the mascot. Done keeps the changes in the draft. Cancel returns to the previous look. With the default read-only connection, Create stays disabled and closing the form discards the draft.

On Mac in an interactive session, right-click a bot in the sidebar to choose **Edit**, **Fork…** or **Archive**. An archived bot offers **Unarchive** and **Delete…**. Confirming **Delete Bot** permanently removes the bot’s chats, files, and worktrees. Its local worktree branches and unpushed changes can be lost. Push any work you want to keep before confirming. Editing, forking and archiving open the conversation first. Forking and archiving still require review.

To open a child conversation, use the **Agents** button above a personal bot’s composer. The sidebar stays on the bot. Each conversation has its own draft. Use **Back** or Escape to return to the bot. Threads and subagent transcripts are read-only. In workspace chats, the same button opens a child’s chat tab. You can also use the Parent and Children rows in Info. Choose **…** for available actions such as **Rename…** and **Archive…**.

With Developer Mode enabled, open a personal bot’s **Info → Debug → Show Full Transcript**. The separate read-only window stays open when you switch conversations. Open **Worked** to inspect verified tool results, or load earlier messages above the first turn. The reader withholds private or incomplete content. Opening the window never sends a prompt or marks a message read.

On Mac, **Add to Chat** also works in active bot conversations that allow changes. Select text in one or more delivered messages. Each excerpt stays linked to its original message when you load earlier history. Up to eight excerpts totaling 4 KiB can fit in a bot message. Their references and your comment count toward its 8 KiB limit. If a source changes, remove that excerpt and select it again.

You can send another message while a bot is working. Up to eight messages can await delivery at once. Each keeps its own text and attachments until the conversation confirms it. **Retry** reuses the original message ID. **Remove** discards a failed or unconfirmed message from this window. If the server already received it, it can still appear in the conversation.

On an interactive local Mac connection, right-click a bot and choose **Move to Section**. Pick an existing section, **New Section…** to name a section and move the bot into it, or **No Section** to return it to the top of the list. This updates the synced bot list and keeps the open conversation and its draft in place. Right-click a section heading to rename it, move it up or down, or delete it. Removing a section returns its bots to the ungrouped list and keeps their conversations. If a change can’t be confirmed, press ⌘R to reload before trying again.

In an interactive session, use **Edit Bot** in the toolbar of an active bot conversation. When the sidebar is hidden, click the bot’s portrait or name above the conversation. Rename the bot or click the portrait in the editor to change its color, headwear or eyewear. Done previews the new look. Save applies the changes. Renaming also updates the bot’s project, workspace and main chat. If the connection drops during Save, Check Again reads the profile without repeating the update.

In **Edit Bot**, choose a model and adjust its available settings, such as reasoning effort. Changes apply immediately to the connected session, even if you cancel an unsaved rename or mascot change. If the change can’t be confirmed, **Reload** checks the current settings without sending the change again. Options require a verified local bot session with a connected agent and an empty prompt queue.

In **Edit Bot → Manage Projects…**, choose a local Git project to give the bot its own read-only checkout. Removing a project removes the bot’s checkout and branch. The original repository stays in place. Review the folder and confirm each change separately. Changes take effect immediately and notify the bot, which may start work. Canceling the profile edit leaves these project changes in place. If a change can’t be confirmed, choose Reload to check the current list.

In an interactive bot conversation, use **Archive Bot** in the toolbar or press ⇧⌘A. Clear any draft or finish sending before you confirm. Archiving stops the bot and archives its agents. Select it under Archived to read its history or choose **Unarchive Bot** to resume chatting. Its agents stay archived.

To fork a local bot, open **Edit Bot → Fork Bot…** with no unsaved profile changes. Choose a name, mascot and model. Select **Next** to review the conversation, files, notes, subscriptions and project checkouts that carry over. The fork gets fresh checkouts. Agents stay with the original bot unless you explicitly turn on **Transfer all agents**. If the server disconnects, check Bots and agent ownership before trying again. A partial fork can exist even if the transfer wasn’t confirmed.

Go to Bot works from both Code and Bots, including bots in collapsed sections. From Code, Blood checks the selected bot on the worktree server before switching. In Bots, searching and dismissing the palette keeps your thread open. Browsing bots works without `--live`.

On macOS, right-click or Control-click a workspace, tab or empty area of the sidebar to open the system menu. Press Escape to return to your previous selection.

Hover over a workspace to pin or unpin it, or right-click its row. Both actions are also available in Command-K for the current workspace. Blood picks up the server’s pins on launch. By default, Blood keeps your changes in your local profile and gives them precedence over that workspace’s synced preference. Unpinning with the button or menu returns a row to its original section. The active tab stays selected.

Right-click an empty part of the workspace sidebar to create a section. Right-click a workspace and choose Move to Section to put it in an existing or new section, or choose No Section. Right-click a heading to rename, move or delete it. Deleting a section keeps its workspaces. A pinned workspace stays under Pinned until you unpin it.

Drag a workspace onto a section heading or between workspaces. In interactive mode, drag within Pinned to reorder workspaces, drag another workspace into Pinned, or drag a pin out into a specific section. Blood remembers the order on this Mac by default. Drag a custom heading to move its section. Drag a tab within its workspace to reorder it for the current window. Split panes move together, and the active draft stays selected.

In the installed Mac app’s interactive mode, right-click an empty area of the sidebar and choose **Sync Pins and Sections** to use Codevisor’s shared layout. Turning it on reads the latest pins and sections without uploading your private layout. Subsequent pin, membership, section and workspace order changes sync with other clients. Turn it off to return to your local choices. A move can update the order, section and pin separately. If a change fails, check the refreshed sidebar before retrying. In both `--worktree` and `--worktree --live`, these section edits stay in `tmp/blood/profile/workspace-sections.json` for this checkout. They do not change the server or other clients.

In interactive mode, right-click a workspace or saved chat on this Mac, a connected machine or an assigned sandbox and choose **Mark as Read** or **Mark as Unread**. The workspace action applies to its displayed home chat. On Mac in interactive mode, you can also right-click a bot and change its read status without switching conversations. Blood automatically marks the selected chat or bot conversation as read once its latest messages are visible in the active window. Automatic reads skip bot threads, outstanding requests for input and unread errors. Mark as Unread holds until you leave the chat or a new update arrives. Read-only and worktree sessions never send automatic read receipts. Blood rechecks the chat and its unread state on the machine that owns it before writing. If either has changed, reopen the menu to see the latest action. Marking a chat as read covers only the messages known when the menu opened.

In interactive mode, right-click a workspace and choose **Rename**, or choose **Rename Workspace…** in Command-K. The dialog names the connected machine for a remote workspace. Sandbox workspaces don’t offer Rename. Type the new name and press Return, or press Escape to cancel. Saving updates the workspace and its main chat on the machine that owns them. Side chats retain their own titles. The client checks for changed ownership and names before writing. The server cannot reject an intervening edit between that check and the write.

Use Command-[ and Command-] to go Back and Forward through the last 100 workspace visits in this window. Each visit remembers its latest tab. Switching tabs preserves Forward history. Press Back from New Chat to return to the last workspace without losing the draft.

Use Command-W, a tab’s hover button or **Close Tab** to close a saved side chat, file, browser or terminal tab in this window. The main chat stays in place. When Stop is available in the selected working side chat, Blood asks before stopping the agent and closing the tab. Turning off **Ask before closing a working chat** in General skips that confirmation. The tab stays open if the turn changes, cancellation is unconfirmed, or questions, queued prompts or unresolved sends are pending. Closing a tab leaves its server pane untouched. Closing a saved chat tab keeps its draft available when you reopen it. Blood asks before quitting with unsaved changes.

Press Shift-Command-T or choose **Reopen Closed Pane** in Command-K to restore a tab. Each workspace remembers the last 20 closures. New Tab also lists older closed chats, saved browser tabs and terminals under their respective choices. Private tabs created in Blood age out after 20 closures. A restored split pane opens as a separate tab beside its former companion.

Right-click the workspace list to group by Project, Machine, or None. Command-K also offers these choices and **Use Automatic Sidebar Grouping**. Your override stays in this checkout’s Blood profile. Automatic follows the saved client preference, then defaults to Machine when the verified local server reports more than one persistent machine. This reads the local machine list without connecting to peers. Only local workspaces are shown.

With Project grouping, drag a project heading or a **No project** chat to arrange them together. The project’s workspaces move as a group. Local and synced layouts remember their own order. Changing the order keeps projects on other machines in their saved positions.

Hover over a group and click the compose icon to open New Chat. A project group needs a unique match in the local project picker. Starting from the machine heading clears the project. The draft stays editable until you send it.

Press Command-Option-Up or Command-Option-Down to step through New Chat, workspaces and visible tabs. With the sidebar visible, Command-Shift-[ and Command-Shift-] follow the same order. With it hidden, they cycle through tabs in the current workspace. Command-1 through Command-9 select tabs directly, starting with the main chat. Click a section heading to collapse or expand it. The active workspace and selected tab stay visible.

Drag the inside edge of the docked sidebar or inspector to resize it. You can also focus the divider and use Left or Right to move it 16 points. Blood remembers widths of 260–360 points for the sidebar and 220–400 points for the inspector in this checkout. The inspector narrows temporarily to leave 320 points for the center pane.

At narrow widths, Command-B opens the sidebar in a drawer below 720 points. The inspector uses a trailing drawer below 960 points. Press Escape or click outside a drawer to dismiss it.

The inspector opens on Info and remembers the last section you selected in this window. Click or drag across the tabs to switch sections. When a tab has focus, Left and Right select the adjacent section and slide it into view. Use the scroll wheel or the arrows at either edge to reveal more tabs without changing the selection.

In a workspace chat, **Inspector → Info** shows background tasks, parent chats and children when available. Open a task to read or copy its latest output (up to 50 lines and 16 KiB). **Show in Chat** opens the matching tool call when it can be found in loaded activity or the 12 most recent activity sections. In interactive mode, choose **Stop…** and confirm **Stop Task** to end a supported task. Select a parent or child to open its conversation. The **Agents** button above the composer also lists children.

On this Mac or a connected machine, opening a child that needs a tab can add it to its creator’s workspace. You can send follow-ups, stop a running turn and answer supported questions there. The **Parent agent** label identifies instructions from the immediate creator. Use the agent’s menu to rename or archive eligible children. In sandboxes, only existing chats in the assigned workspace are available.

In an interactive local session or with `--worktree --live`, press ⌘T and choose **Changes**. Open a split to review alongside a chat or file. Each tab starts with **Branch**. Switch to Uncommitted, Unstaged, Staged or Last Turn, or press ⌘R to refresh. Visible comparisons check for updates while the window is active. Mark Viewed folds a diff until its content changes. Reopening a recent tab restores its comparison and viewed files.

For a temporary comparison starting with Uncommitted, open **Inspector → Info → Review Changes**. Branch starts with the project’s saved base or the server default. Use **Base Branch…** to search local and remote-tracking branches for this comparison. Changing the comparison leaves project settings alone. Mark Viewed tracks a file while the sheet is open and clears when the changes differ. Last Turn requires a snapshot from the start of an agent turn. Select a file to read its numbered changes with three lines of context. Large comparisons have page controls. The server returns up to 300 files. Binary files and changes over the preview limits show a notice. Refresh takes a new snapshot. Escape returns to the inspector.

Review requires interactive access because the server can write temporary Git objects while taking a snapshot. It leaves the working files and staged changes alone.

Press Command-Option-B in a chat or file with a verified local checkout to open the inspector. Files follows the selected tab's checkout. Select a folder to expand it or a file to reuse an open tab or start a temporary preview. Hiding the panel keeps expanded folders for this checkout. Click the active Files tab again to reload the root. Files shows dotfiles like `.gitignore` and `.github`, skips `.git` and symbolic links, and lists up to 256 entries per folder and 1,024 rows in total.

In an interactive local window or with `--worktree --live`, choose **New File** or **New Folder** in Files. Blood creates the item inside the selected folder, beside the selected file, or at the checkout root when the selection is empty. You can use a dot-prefixed name such as `.editorconfig`. Existing items are never replaced. New folders expand and supported text files open for editing. Use **Save** to write your edits. If creation cannot be confirmed, close the dialog to reload Files and check the folder before trying again.

Files reuses one temporary preview per workspace. On macOS its tab title is italic until you keep the file open. Double-click a file or its selected sidebar tab to keep it open. To close a file, hover over its row and click the close button or press Command-W in the file. Right-click a background file to choose **Close Tab**. For **Keep Tab** on a temporary preview, hold Option as you right-click on macOS. Other platforms include both commands in the same menu. Closing a local draft with unsaved changes asks for confirmation. Opening, keeping and closing tabs affects only the current Blood window. Restarting reloads the server’s tabs.

Use Up and Down to move the selection, Left and Right to navigate folders, Space to preview, and Command-O or Command-Down to keep a file open. Type a filename prefix to jump to it. Case folding applies to ASCII letters. Shift extends the selection and Command-click toggles individual files. Command-A selects all visible entries. Clicking below the list clears the selection.

In either connected mode on Mac, select items in Files and press Command-C to copy them for Finder. Option-Command-C copies their full paths, one per line in display order. Drag a file or folder into Finder to export that row. Right-click for **Copy**, **Copy Path** or **Download**. Download copies selected items to Downloads, adding a number when a name is taken. It skips redundant selections inside a selected folder. Folders containing symbolic links or special files can’t be downloaded. Blood checks that the selection still belongs to this checkout before exporting it. If anything moved, refresh Files and select the items again.

In interactive mode on Mac, drag items from Finder into Files or use **Import Files and Folders…**. Drop on a folder to copy into it, on a file to copy beside it, or below the list to copy into the workspace root. Hovering over a folder opens it. Blood keeps both copies when names match. Cancel stops remaining work. Check the folder after an interruption because a copy may already have been written.

Choose up to 64 local items at once. A selection can contain up to 2,048 files and folders across 32 levels, with a limit of 500 MiB per file and 2 GiB total. Blood skips `.git` and `.DS_Store` and rejects symbolic links. Imported folders include other hidden files.

In interactive Files, select a file or folder and press Return, click the pencil, or choose **Rename** from the context menu. Type over the selected name to keep the extension. Return confirms and Escape cancels. Open tabs and previews follow the rename, including files inside a renamed folder. Save or discard edits before changing the extension. On case-insensitive volumes, use an intermediate name to change just the capitalization.

The server moves the entry and then updates each registered file tab. If verification fails, check Files and reopen the affected tabs before saving. Blood leaves edits in memory and never retries a move automatically.

On an interactive Mac with Trash available, select files or folders in Files and press Command-Delete, click the trash can, or choose **Move to Trash** from the context menu. Review the selection and choose **Move to Trash**. Return and Escape cancel. Save or discard workspace edits first. Select a folder on its own to include its contents. Blood uses the Mac Trash and never falls back to permanent deletion. If a move is interrupted, check the Trash and refresh Files before trying again.

Open Links in a connected workspace to see sites mentioned in its chats. Blood lists titles and origins without visiting the sites. Choose Load More Links for older results, up to 2,048 distinct addresses. Use Copy Link to copy a complete address, including any private query parameters. On an interactive Mac connection, select the title to open it in a private Blood tab, or choose the globe to use your default browser. Blood verifies the link again before each action. Returning to an open private tab keeps the page in place. Reopening a closed tab offers the site’s home page. Read-Only allows copying.

Choose **Harness** to see the saved context count for the current chat. **Load Usage** can contact your provider to check plan limits and show which parts of the chat use the most context. The markers on the meters show how much of each time window has elapsed. After a complete check, Blood refreshes every two minutes while the tab is visible. Switch tabs or close the inspector to stop. Read-Only uses saved counts only.

Open **Machine** to check CPU and GPU history, memory, disk space, connection latency and uptime. Stats refresh every three seconds while visible, including in Read-Only. Collapse **Stats** to pause. Some machines don’t report GPU or disk usage.

Open **Media** to browse image and video thumbnails from workspace chats. Choose **Load More Media** for older items. Select an image or video to view it, use the left and right arrow keys to switch items, and press Escape to return. Images include PNG, JPEG, GIF and WebP files up to 32 MB. Blood checks that each attachment still belongs to a visible chat before opening it.

On Mac, select an MP4, MOV or M4V video up to 500 MB in Media or directly in a workspace conversation. In chat, use the left and right arrow keys to move between the images and videos in that message. Blood downloads a temporary local copy, checks it again before playing, and removes it when you leave the video. Some earlier attachments, external media references and unsupported formats may be unavailable.

The timeline shows when an agent is generating an image. Once the answer is ready, open an attached screenshot or generated image from the message. Verified screenshots returned by a tool also appear in Media.

Select Info again to refresh the workspace summary. Active local bot conversations and threads also show summaries and previews of media and link origins. Files is available from regular chats and file tabs.

To launch directly into an open file, use `node apps/blood/dev.mjs run --worktree --tab "file:$PANE_ID"`. Opening a file rechecks the machine, workspace and registered checkout, plus the pane for an existing tab. The reader accepts supported text formats up to 128 KiB and 2,000 lines. It skips symlinks, multiply linked files and ambiguous checkouts. Paths are checked before the request and against the returned document. The server resolves paths independently, so use only trusted development checkouts.

Select a PNG, JPEG or WebP file in Files to open a read-only image preview. Double-click to zoom, then drag or scroll to pan. Pinch and smart zoom work on macOS. The reader checks the file and its checkout before and after loading the image. It accepts up to 32 MiB and 48 million pixels and fits the first frame to a maximum edge of 2,048 pixels. Zoom uses that decoded image. Press ⌘+ or ⌘− to zoom around the center, and ⌘0 to fit the image again.

Open **File Actions** and use the arrows or Tab to choose an action. Return activates it and Escape closes the menu. **Save As…** (⌘S or ⇧⌘S) saves the original to a new file with the same image format. **Copy** (⌘C) puts a PNG of the first frame on the clipboard. On macOS, **Download** saves the original in Downloads with a number if needed, and **Share…** opens the system picker. A sharing service can change the image format. Each action checks that the original still matches what you opened. Reopen the preview if the file changed.

Use ⌘T to open New Tab in the current workspace. In an eligible chat or kept file, ⌘D opens the picker on the right and ⇧⌘D opens it below. Filter by typing, move with the arrows and press Return to choose. Escape clears the search or goes back one level. ⌘W closes the picker. In a local interactive Mac workspace, choose **Plugin Panes** to add a tab from an enabled plugin. The pane is saved to your workspace. Closing it removes the saved tab, and reopening creates a new one. Blood asks before opening an external website or adding text to the main chat draft. Review the draft and send it yourself.

Choose **Side Chat** to start a separate draft in the workspace’s verified checkout. Switching panes keeps its text, files, model and reasoning level. ⌘W asks before discarding unsent work. Drafts live in this window. **Open Chat** lists existing chats, and **File** browses the checkout. The standalone picker can also show existing browser and terminal summaries.

Side Chat is draft-only in read-only mode. With `--live`, the first Send creates a deferred session in the existing workspace and queues the prompt. It keeps the main chat and uses the current checkout, including a registered managed worktree. Retry first checks for an existing session. Blood checks ownership before each write, but the server can still change between the check and the write.

To view more panes, click the pane you want to split and press ⌘D for right or ⇧⌘D for below. Repeat in an open chat or file. On an interactive Mac, choose a terminal or browser in the split picker. Click a pane to interact with it. The other panes stay visible and connected. You can split a terminal or browser again. The pane menu also offers **Split Left** and **Split Above**. To add another open file, press ⌘K and choose **Split Right with** or **Split Below with**. The command lists other open files in the same workspace and checkout. Keep a temporary file open first. Drag the divider or use its accessibility controls to resize. Click a pane or press ⌥⌘[ or ⌥⌘] to move backward or forward through the layout. Press ⌘K and type **Focus Split** to pick an adjacent pane by direction. Use **Pane actions** to swap two panes, rotate the focused group, close a pane or move all panes into separate tabs.

In a two-pane split without browsers or terminals, choose **Float** from the pane’s menu or ⌘K to put it over the other pane. The main chat stays docked. Drag the title to move the card and the edges or corners to resize it. Keyboard users can focus the title or a resize handle and press the arrow keys. **Return to Workspace** restores the original split and divider position. Both panes scroll independently.

Each split occupies one sidebar and numbered tab position. Blood remembers up to 64 split layouts while the window is open. Only the focused pane accepts typing. Visible workspace chats keep refreshing as you work. Closing a pane leaves the others together. ⇧⌘T restores a recently closed pane to its old position if the remaining tabs and layout still match. Otherwise the reopened pane gets its own tab. Blood still prompts before dropping an unsaved draft.

Press ⌘F in a chat to search the assistant replies loaded in that tab, including visible link labels and code. In a file, ⌘F searches the entire source, including lines above a link destination. Return and ⌘G move forward. Hold Shift to go back. Escape dismisses Find. Each of the last 16 tabs keeps its own query in memory. In the editor, ⌘F can start from a single-line selection up to 512 UTF-8 bytes. ⌥⌘F opens Replace. Tab and Shift-Tab cycle between the two fields. Replace changes the selection only when it matches the query. Otherwise it selects the next match. You can search read-only files too.

In a file, press ⌃G or choose Go to Line… from File Actions or the command palette. Enter a one-based line number. Go returns to source. Cancel preserves the preview or search field.

Source files open with line numbers visible and wrapping off. Scroll horizontally or use Shift with the mouse wheel to see the rest of a line. The gutter stays fixed. Choose Wrap Lines or Show Line Numbers from File Actions or ⌘K. Blood remembers these choices for each open file. The caret stays on the same screen row when space permits. If you have scrolled away from it, the first visible source line stays in view.

Use the eye button to switch a Markdown file between source and a formatted preview. On macOS, Windows and Linux, the source editor colors the current draft using the same 22 languages, queries and GitHub light and dark themes as Swift. Unsupported formats use the simpler source view, which still highlights Markdown headings and links. Selecting a relative text link opens its document on the same checkout. A line fragment like `#L3` opens the source and highlights that line. The preview never fetches embedded resources. File Actions lets you copy the name or text.

In the macOS worktree app, use the eye button on an HTML or HTM file to preview your current draft in WebKit. Each file keeps its own page while you switch panes, float, resize or dock it. Static text, basic inline CSS, disclosures and jumps to headings within the page work. Scripts, forms, images, external links and other resources are disabled. Find returns to the editor. Other platforms and headless frames show HTML source.

For verified writable text files, Blood keeps your edits in memory. Typing keeps a temporary tab open. Tab inserts two spaces or indents the selected lines. Shift-Tab removes one indentation level. Use ⌘Z to undo and ⇧⌘Z to redo. Source, Markdown and HTML previews share the draft. You can keep up to 24 edited files open. Reopening a file checks the original version and flags changes while preserving your edits.

Blood never autosaves file edits. Unsaved edits have no disk backup.

- For supported text files, choose **File Actions → Save** (⌘S) to update the original in your workspace. This requires interactive mode (**Connect and Allow Changes** on Mac or `--worktree --live` in development).
- In either mode, **File Actions → Save a Copy…** (⇧⌘S) exports a new UTF-8 file with LF line endings and leaves the original untouched. In Read-Only, ⌘S also opens **Save a Copy…**. Pick a new, visible text filename in an existing folder you own. On Unix, the folder must disallow writes by other users.

If Blood detects a conflict, it keeps your draft and blocks **Save**. Review your edits against the latest version. **Keep My Edits** leaves the original untouched. Choose **Save** again to replace the version you reviewed with your draft. **Discard Changes…** restores the last verified contents.

Use Command-B for the sidebar and Command-N to return to your draft. Type to filter projects or models, then use the arrow keys, Control-N/J or Control-P/K to highlight a result. Return accepts the highlighted choice. Escape dismisses the menu and returns to the draft. Each loaded chat has an independent local draft, selection and undo history. The composer displays that session's current model and reasoning level. Selections and undo history last for the current run. Reopen a chat or file for fresh text and restart the client to refresh the workspace list.

On an enrolled Mac with **Connect and Allow Changes**, open **New chat** and choose the machine under your draft. Search by name or use the arrow keys and Return. **Connect & trust** remembers that machine’s key for your Cloud account. If the key changed, review it in **Settings → Machines** before reconnecting.

Choose a project, run location and model on that machine. In the project picker, **Add Project…** browses the connected machine’s folders. Choose **Suggestions** for recent folders that aren’t registered. Select one to review its path, or choose **Browse** to return. Use the arrow keys to navigate, **Go to Folder…** for an absolute path or a path starting with `~/`, or **New Folder…** to create a directory there. **Add Project** selects the current folder for this draft. This picker requires a direct folder path without symbolic links. Blood keeps your text and separates the local and remote selections. The sidebar picks up new remote workspaces, chats, renames and status changes during this connection. You can preview and save images, videos and documents from those chats. Select the machine again after reopening Blood to load its chats. Remote drafts stay on this Mac. Attachments go to the selected machine when you send, up to 32 MiB per file or the server’s smaller limit. Use **Files** to browse folders, edit text and preview PNG, JPEG and WebP images on the connected machine. Save with **⌘S**. If the remote version changes, review it alongside your draft before saving again. **Save a Copy…** writes to this Mac. **New Tab → Changes** reviews that checkout’s Git diff. You can open a subagent’s activity in a tab or split next to its parent chat. Choose **New Tab → Terminal** to review the folder and start a shell on the selected machine. Switching tabs keeps its session connected. Choose **New Tab → Side Chat** to start a separate conversation on the same machine or sandbox, even when New Chat targets another machine. Browser tabs remain local. In the inspector, **Info** shows the remote project and background tasks. **Machine** shows resource use and relay latency. **Harness** shows the model and context. Choose **Load Usage** to check the provider on that machine.

In **Links**, copy a workspace URL or open it in this Mac’s default browser. A localhost address opens on this Mac. **Media** shows photos and videos from the connected workspace, including video posters. Select an item to view the full image or play the video.

To start a sandbox from this Mac, select a project or **No project**. In the machine picker, choose **New Sandbox…**, select a profile and review setup before choosing **Start Sandbox**. Providers may charge for a running sandbox. A project with a repository URL gets a fresh clone. Other sandboxes start empty. Local changes stay on your Mac. Closing this menu leaves setup running. Reopen it and choose **Check Sandbox Setup** to see progress without creating another machine.

In **New chat**, open the machine picker and search for **Sandbox** to see ready sandboxes. Select one to open its assigned conversation. If the workspace is still empty, the project stays fixed while you choose a model. Your next new chat starts back on this Mac.

In the project picker, **No project** starts a scratch chat. The list groups verified local checkouts by repository. On a connected computer you can star each checkout separately, including when several use the same repository. New Chat and Settings search every group in the server’s navigation snapshot, including locations that arrive on later pages. **Manage projects…** opens Settings → Projects. Star a project or **No project** with the star button or Command-Shift-F. Blood reads synced favorites when the app opens and keeps changes in this worktree’s own profile. It never changes Swift’s preferences.

Open **New Project…** from the command palette with ⌘K. **Choose Folder…** lets you inspect a local folder in read-only worktree mode. With `--live`, confirm **Add Project** in the system folder picker to register that folder. You can also select a recent folder with the arrow keys and press Return or double-click a tile to add it. If the response is lost, **Check Again** looks for the original registration without posting a second request. Closing the sheet keeps an uncertain attempt in memory for this run.

Choose **Clone Repository…** to enter an HTTPS or SSH Git URL. The name follows the URL until you edit it. In New Chat, choose a machine and open **Project → Add Project… → Clone Repository…** to clone there. Check the machine shown above the URL, then choose **Clone**. Cloning requires an interactive connection. The server chooses the destination and may reuse an existing project. Keep credentials out of the URL. If the response is lost, **Check Again** checks the same job. You can return to Add Project and use **Check Clone** to resume during this run. Cancelling can race with completion. Blood opens a completed project only after verifying its identity and checkout.

When you choose a local Git project, use the adjacent menu to choose **Project directory** or **New worktree**. It starts at the project’s saved default. Blood remembers your choice per project for the current run. **Manage Project…** opens that specific project in Settings.

In the model picker, click the star beside a model or highlight it and press Command-Shift-F. Tab and Space also toggle the highlighted model’s star. Favorites appear first in saved order and keep the current selection unchanged. You can star a model on a connected machine. The favorite stays in this Mac’s profile and appears wherever that harness offers the same model. Blood stores up to 64 favorites per checkout in `tmp/blood/profile/model-picker.json`. Frames can display saved favorites. Only the interactive client can change them.

Use Option-Return or Shift-Return to insert a line break. The composer wraps text and grows to show up to fourteen lines. Drag across visible lines to select text or Shift-click to extend a selection. Command-A selects the entire draft. Option-Left and Option-Right move by word. Command-Up and Command-Down move to the beginning and end. Hold Shift while moving to extend the selection. Copy, cut, paste, undo and redo work across lines. The draft limit is 64 KiB of UTF-8 text.

In a connected chat with attachments enabled, use Command-V on macOS or Ctrl-V on Windows to paste copied files or a screenshot. Blood checks for files first, then PNG images, then text. macOS also converts TIFF screenshots to PNG. Pasted images are limited to 32 MiB and 48 million pixels. Inspect or remove them before sending. Upload starts when you send the message.

On Mac, drag files from Finder onto the active conversation or New chat. Release over **Drop to attach** to add them to that draft. In a split, focus the destination pane first. A message holds up to ten attachments.

In the attachment picker, Tab, Shift-Tab and the arrow keys move between choices. Press Return or Space to select the focused item. Escape returns to the composer. Blood asks before discarding unsaved draft changes, pending submissions or unsaved file edits.

Blood checks for local workspace changes every three seconds while you use the sidebar, command palette, Rename, the project picker or the Projects list in Settings. New projects, workspaces with a main chat and side chats can appear while you type. Blood keeps your current selection and drafts. Closing a tab in this window keeps it closed. Reopen the app to pick up external archive, restore and pane replacement changes.

Blood checks visible workspace chats and the open bot conversation for new replies every three seconds, even when the sidebar is hidden. This includes the other panes of a split. Scrolling near the top of an inactive chat loads older messages without taking keyboard focus. Archived chats and bot threads are excluded. Use Command-R to refresh a bot thread.

When the server reports changes, Blood refreshes names and activity for verified workspaces and chats. Working time uses the server’s turn start. With Reduce Motion enabled the activity glyph stays still. Reading these indicators does not mark a conversation as read.

## Browser and terminal tabs

On Mac, press ⌘T and choose **New Private Browser**, **New Browser with History** or **New Terminal…** in an interactive connection. [Browser and terminal controls](BROWSER-AND-TERMINAL.md) covers private sessions, address suggestions, shortcuts, downloads, restarting a shell and using the portable text viewer.

Some Markdown and tool views, continuous event streaming and fleet-wide Cloud controls remain incomplete.

## Mac app with local workspaces

The separate Apple silicon app runs on macOS 15 or later. Open Codevisor first so its local server is running. Blood checks its own signature and both bundled helpers before connecting. Choose a mode each time you open the app.

- **Connect Read-Only** is the default. You can browse local workspaces and conversations, type drafts and export copies. Sending, attachments and saving to originals stay disabled.
- **Connect and Allow Changes** starts interactive mode. You can send real prompts, change local workspaces and use **Save** to update supported text files. Some changes in Settings sync to other machines. Blood never autosaves file edits. Use a test workspace for your first session.
- **Open Offline Sample** uses the same local example as the standalone preview. It requires no server.

Cancel during connection to return to the choices. If the server is unavailable, start Codevisor and select Retry. A damaged or unsigned app can only open the sample. The two apps share your local Codevisor workspaces. Blood keeps its own preferences and drafts.

To build a local copy, set `BLOOD_BIN` to the full path of the pinned compiler and run `node apps/blood/mac/dev.mjs --build-only`. Omit `--build-only` to launch it. Use `--dev` for unoptimized builds. These copies use ad hoc signing. The build tests the reader separately against temporary workspaces. Use the development commands below to try the local connection from source.

## Test the standalone Mac reader

On Apple silicon, run `node apps/blood/mac/build-reader.mjs` with Xcode command line tools and the workspace dependencies installed. It verifies the pinned Node distribution, compiles the native image handlers, bundles the artwork and exercises both access modes in temporary directories. The smoke test uses a synthetic service and covers photo staging, submission and thumbnail reads. Its ad hoc signatures are for local checks only.

## Connect to the local Mac app

Run `node apps/blood/dev.mjs run --local=read-only` to browse workspaces on the server managed by Codevisor on this Mac. Start Codevisor first. Blood checks the local startup records, database owner and server identity. If that server restarts, reopen Blood.

Choose `--local=interactive` to send prompts, change real workspaces and save edits to supported text files. Both modes store Blood preferences in `~/Library/Application Support/Codevisor Blood`. Read-only keeps drafts in memory and never opens your interactive drafts. It allows local preferences and user-initiated exports but disables server changes, file staging and provider discovery.

Each Mac connection mode reopens its last Code workspace or bot conversation. Switch between Code and Bots to return to the previous selection in each view. Blood stores identifiers as hashes in `sidebar-selection.json`. If the tab is gone, Blood tries the workspace’s main chat. If the workspace has changed identity, it opens New Chat. Active browser, terminal, image and temporary tabs fall back to the main chat.

With **Connect and Allow Changes**, New Chat remembers the project, each Git project’s run location, your last model and its settings separately for this Mac and each connected computer. Select the computer again to restore those choices. A sandbox uses its assigned project. Open New Chat to check the saved model against the provider’s current choices. Blood restores options only for the same account. It skips permission modes and Persistent mode. The local files `project-defaults.json` and `model-defaults.json` use hashed identifiers. Choose **No project** to return to a scratch folder.

In **Connect and Allow Changes**, Blood remembers unsent text and attachments on this Mac for New Chat, local workspace chats and active bot conversations. It stores plain text in `composer-drafts.json` and private file copies in `Draft Attachments` in its preferences folder. Remove a file from the draft to drop its saved copy. Sending clears the saved draft. The original files stay untouched.

Reopen a conversation to continue editing. If a file is missing, reattach it if needed, then choose **Continue without missing files** to keep the available files and resume editing. Blood never sends a restored draft automatically. It warns you if it can’t save changes. Quotes and edits to queued messages last for the current run.

These choices are exclusive to the Mac development launcher. They cannot be combined with `--worktree`, `--live`, harness management, tab or model selection, or attachment arguments. The standalone preview stays offline.

## Open Settings

Use Command-comma or select Settings in the command palette. The separate window remembers its page and history for the session. Use Command-[ and Command-] to go back and forward. Command-W closes Settings. In General, Tab and Shift-Tab follow controls below the fold. Page Up, Page Down, Home and End scroll the form.

In the installed Mac app, **Open at login** opens Blood’s connection chooser when you sign in to macOS. It never chooses a connection mode for you. If macOS requires approval, select **Open Login Items…**. Development builds and the offline sample omit this setting.

The theme and confirmation switches are local to Blood. The worktree reader saves them in `tmp/blood/profile/general-preferences.json`. The connected Mac client uses `~/Library/Application Support/Codevisor Blood/general-preferences.json`. Blood applies each change after saving it.

On Mac, closing the main window keeps your session and edits open. Click the Dock icon or choose **Window → Show Codevisor Blood** to return. With **Menu bar mode** on, Blood starts with the main window hidden and keeps its Dock icon while you have a window open or minimized. Use the menu bar icon to reopen Blood or access Settings. Quit with Command-Q to end the session.

The Mac app and the worktree reader load Settings from the connected machine. Command-R refreshes the current page. Read-only connections can inspect stored settings. To make changes, use **Connect and Allow Changes** or run a development worktree with `--live`. The offline sample keeps simulated changes in memory until you quit.

- **Notifications** on Mac offers separate sounds for finished workspace chats and requests for input. Choose a built-in or installed sound, or use **Add Sound…** in either picker to select and preview an import. You can store up to 64 mono or stereo clips of five seconds or less (32 MiB each). Blood converts the audio to a local copy in `~/Library/Sounds`. Choose the sound for either alert and use **Play** to preview it. **Remove…** deletes only Blood’s copy and resets affected alerts to Glass for finished chats and Ping for requests. Turn notifications on in Blood and allow alerts in macOS for background banners. New bot replies and requests for input are included while you work in Code. Chats on connected machines and in sandboxes use the same alerts and read controls, including side chats. Opening an alert requires the same account, machine and conversation. Blood suppresses alerts for the selected chat in the focused main window. Alerts show only the workspace or bot name. Clicking a bot alert reopens the conversation only if the same bot, workspace and session are still available. Blood skips existing unread messages on first load and pauses notifications in menu bar mode.
- Enable **Developer → Feed** to open Feed from either sidebar on a connected Mac. After you connect another computer with Feed enabled, posts from both computers appear together. A shared post appears once. Select a post to read its thread. Replies go to the author’s computer when it holds the original post, or to another connected computer with that post. New top-level posts use this Mac. Interactive connections can like, post, reply and delete. Press Return to post or Shift-Return for a new line. Type @ to choose a person. A post can include 280 Unicode characters and four photos or videos. Drafts stay in memory per thread until you quit or turn Feed off.
- Enable **Developer → iOS Distribution** to see signed iPhone builds in local Mac chats. For a current build, open the conversation on your iPhone to download it. If the card says the build expired, ask for a new build.
- **Developer** shows the synced Stable or Alpha channel and experimental flags. Changing either requires confirmation. Machine overrides and Blood’s own release channel are separate.
- **Voice** appears when enabled in Developer. Choose a voice, add or remove your synced OpenAI key and preview a voice on Mac. Previews require confirmation and can incur charges. On an interactive Mac connection, use the phone in a bot’s conversation to start a call. Before microphone access Blood asks for confirmation and explains what goes to OpenAI. The floating call controls let you mute, return to the bot, or hang up while using another workspace.
- **Account** shows the machine’s Cloud connection and relay status. In the installed Mac app with changes allowed, choose **Manage Account…** to sign in by email, create an account, verify your address or reset your password. Blood stores its session in this Mac’s Keychain. You can see connected providers or sign out without changing this machine’s registration. Read-only mode and development builds leave that session alone.
- With **Connected Agents** enabled in Developer settings, signed-in users can open **Manage Account… → Manage Agents…** to copy the hosted MCP URL or review which apps have access. Disconnecting one app requires confirmation. Blood checks the account and selected connection again before removing access, then reloads the list.
- **Delete Account** permanently deletes your signed-in Cloud account and disconnects all its machines. Local files and chats remain. Review the account shown before confirming. Cancel has keyboard focus when the confirmation appears. If Cloud asks for a fresh sign-in, sign out and sign back in first.
- Use **More Sign-In Options…** for GitHub or Apple when available. After signing in, choose **Connect Account…** to add another sign-in method. Finish in the system browser while the Account page is open. Going back or closing Settings cancels the request in Blood.
- **Machines** lists the local and remote machines. While the main list is visible it checks reachability every ten seconds. In interactive mode you can disconnect a remote machine or change local network access. In the installed Mac app, open a remote machine’s **Details → Machine Key…** to see its fingerprint. Blood saves the first verified fingerprint for that account on this Mac. If the key changes, verify the replacement before choosing **Trust New Key**. Choose **Check Connection** on a trusted online machine to verify its server, platform and version over the Codevisor Cloud relay. In the Mac app, **Connect over LAN → Set Up…** asks before allowing direct connections. Blood remembers the choice for that machine and reapplies it on the first interactive connection after a server restart. The switch shows your choice. The text below it reports the server’s last response and any macOS permission issue. Read-only connections never change this setting or check network permission. On Mac, sign in to the Cloud account that owns this machine and choose **Details → Edit…** to rename a device or choose its icon. Review the changes before saving. The new name and icon apply across your Cloud account.
- **Sandboxes** shows providers, accounts and profiles. Create and edit supported accounts and profiles. On Mac, enter new credentials in protected fields. Leave saved credentials blank to keep them. When signed in to Codevisor Cloud on Mac, review the sandbox statement and choose **Continue** to enable cloud sandboxes for that account. Only verified unused local accounts can be removed here.
- In the installed Mac app, **General → Data on This Mac → Delete Blood Data…** signs you out and restarts Blood after confirmation. Save edits first. This clears local preferences, drafts, attachment copies, custom sounds and plugin website data. Menu bar mode, server chats, projects and original files stay intact.
- In **General**, choose how long to keep archived chats and switch usage analytics or crash reporting on or off. These settings sync across machines. Shortening retention and enabling reporting require confirmation. Read-only connections show saved choices. “Not set” means the machine has no saved choice.
- When an agent asks for a plugin, choose **Connect** on its card in the chat or bot conversation. Blood opens that plugin’s catalog entry or installed settings on the connected Mac. Review the requested access before installing or adding an account. You can keep chatting while setup is pending.
- **Plugins** shows built-in tools, installed plugins, capabilities and automations. Choose **Browse Plugins** to search the public catalog. In interactive mode, choose **Details** and **Add…** on a supported plugin to review its publisher, version, permissions and terms. **Install** requires confirmation. Blood saves a local consent record before asking the server to install the plugin.
- When signed in, the installed Mac app applies your blocked publishers to the catalog. Signing in syncs approvals made while signed out. Pending approvals for an account stay with that account. Blood retries delivery when you reopen Plugins or check your account. If Blood can’t verify your publisher preferences, refresh your sign-in under Account and try again.
- **Add MCP…** on an interactive Mac connects a custom HTTP server or local command. Confirm **Detect Authorization** to check an HTTP endpoint or choose a method yourself. Review the service or command and Plugin Terms before adding the server. Use protected fields for tokens, OAuth client credentials, header values and environment values. Commands and arguments are public and included in consent records.
- **Edit Server…** changes authorization, individual headers and environment variables. Updating an HTTP path keeps existing credentials on the same origin. Add a separate server to change the host, port or protocol. Changing the local command or its arguments asks for fresh consent and drops the old environment variables.
- **Sign In…** opens your browser through the verified local server for supported OAuth connections. Keep the plugin page open for automatic status updates. Closing it stops polling. **Sign Out** disconnects the account.
- On Mac, **Add Account…** supports guided Gmail, 1Password and Slack setup for eligible bundled plugins. Slack requires an existing Cloud connection. Blood also supports availability changes, disconnecting accounts and removing eligible plugins.
- Open **Plugins → GitHub → Details → Accounts → View** to check installation access. This can contact GitHub. Blood shows whether each installation has access to all or selected repositories and flags suspended installations.
- **Skills** lets you read installed instructions. Interactive mode adds creation, editing, removal and selective import from supported GitHub and GitLab repositories.
- **Harnesses** and **Updates** show local readiness and update progress. The Updates overview refreshes local status every ten seconds, or every two seconds while an update runs. In interactive mode you can confirm checks, installation and updates for supported harnesses. To cancel an active harness update, confirm **Stop Update**. Paused chats resume. Some preferences sync across machines. Development worktrees require both `--live` and `--manage-harnesses` for these actions in Settings. Blood itself updates separately.
- In **Connect and Allow Changes**, **Updates** also lists connected personal computers. Choose **Check for Updates** to contact release services and harness providers. Review a computer’s versions before confirming **Update**. **Update All** covers the listed computers and skips major harness upgrades. When several computers have updates, **Update Computer** installs the eligible updates on one computer. The Codevisor app manages the server on this Mac.
- Remote server updates follow the synced Stable or Alpha channel. While chats are pausing you can choose **Stop Update**. Keep Updates open to see when the computer reconnects. If a request can’t be confirmed, Blood stops submitting the remaining updates. Check each computer’s status before trying again.
- In **Harnesses**, choose **Manage** beside a connected computer to rescan or check for updates. Compare versions under each harness. Choose **Details** beside the computer to install a harness or switch its active account. Switching can affect open chats. Enable and Disable can also affect computers that share preferences. On this Mac, **Manage Accounts** also offers sign-in, sign-out and removal when the harness reports verified account details. Available methods include browser, device code and API key. Confirm before opening the provider’s website. You can switch Settings tabs during sign-in and return to Harnesses to continue or cancel.
- Under **OpenCode**, choose **Manage Profiles** to add and select a profile, rename it or remove it along with its saved provider credentials. Search **Providers** in a profile or in **Pi** to review access, sign in, replace a connection or sign out. The default profile and Pi support provider sign-in. Managed OpenCode profiles can also use API keys. Some providers need a browser flow or setup that Blood can’t complete. In that case, use the harness itself.

In Projects, press Command-F to search names, repository keys or registered folders. Open a result for its locations and Git defaults. Use the copy buttons for full paths, repository names and saved base branches, even when the label is shortened. Back and Forward keep the search. Command-R rereads registered locations and storage. In **Storage**, choose **Choose Disk…** to see free space on each disk. Confirm **Move…** to move this machine’s workspaces and cloned projects. Folders added manually stay where they are. **Cancel Move** is available during copying. When copying finishes, chats pause briefly and open terminals restart. Under **Clone Location** on older servers, choose **Change Location…**, pick a folder or type a path such as `~/src`, then confirm **Save**. **Reset to Default** restores the old server’s default for new clones. Under **New Worktrees**, choose **Base Branches…** to inspect the saved Git defaults. Open a Git project and choose **Change Base Branch…** to fetch and search branches, then confirm a base for future worktrees. The plus button opens Add Project in the main window. In interactive mode, **Delete Project…** lists the affected folders and chats before confirmation. Both deletion options erase project chats and discard worktrees. **Delete Project and Files** also removes the listed project folders, including uncommitted files, where supported. Changes across multiple registrations happen one at a time. If confirmation fails, refresh Projects before taking further action.

Shortcuts lists supported bindings by category, including context-specific actions that may be unavailable in the current tab. Disabled sections are unavailable in this client.

## Inspect updates

The worktree sidebar shows how many local harness updates are available. Click the count or choose **Show Updates…** in Command-K to see installed and available versions. Command-R rereads the local report. If the refresh fails, the sheet keeps the last report visible. Escape or Command-W closes the sheet. The report can be stale. Reading the local catalog can trigger the server’s usual background account status probes. Opening this sidebar report never requests installation, account changes or forced update checks. Blood reads the report on startup and explicit refresh.

## Inspect harnesses

In the interactive Mac app, open the model picker and press Command-R or choose **Refresh Models** to check again. Your search and current choice carry over when the same model is available. If the previous model is missing, choose another one or refresh after signing in.

Search for the provider by name. **Sign in to use…** opens that provider’s accounts in Harnesses. From there, choose an account and start sign-in explicitly. **Manage Harnesses…** opens the full list. If inspection failed, refresh the models after checking the provider.

In a worktree, choose Manage Harnesses… in the New Chat model picker to see the latest stored readiness reports for this machine. They can be stale. Use Refresh or Command-R to reread the reports and reload model choices. Done or Escape returns to your draft.

The panel is read-only by default. Run `node apps/blood/dev.mjs run --worktree --manage-harnesses` to allow changes to an existing managed harness. Confirming Enable or Disable changes the shared preference for **all machines** that sync with this server. This flag is independent of `--live`. The panel does not manage accounts, install or uninstall harnesses.

## Start or continue a development chat

Run `node apps/blood/dev.mjs run --worktree --live` for interactive mode. You can save edits to supported text files, change a chat’s read status, rename, archive or restore workspaces, and send messages and attachments to a real harness. Optionally add `--tab "$SESSION_ID"` to start in a particular local chat. Only use trusted development projects. Sending can start real work in the selected checkout.

In interactive mode, hover over an eligible workspace for **Archive** or **Restore**, or right-click its row. For a connected computer, check the machine name on the confirmation sheet. These actions are unavailable in sandboxes. These actions leave an unrelated draft and its selection in place. Use Command-Shift-A or **Archive Workspace** in Command-K for the current workspace. Choose **Restore Workspace** from Command-K while viewing an archive. Both actions require review. Return and Escape cancel. Archiving closes terminals and may remove a managed worktree and its branch. Copy any Git-ignored files you need elsewhere first. Restore cannot recover those files.

Blood currently supports an ordinary local workspace with one verified checkout and no attached agents. Send or save unsent edits elsewhere and wait for chats to finish before archiving. If the change is unconfirmed, check the workspace before trying again. Blood never retries it automatically.

In New Chat, choose a model. Open the adjacent parameter control to search the available reasoning levels and other settings. Use the arrows and Return to select a value. Blood remembers your choices per model while the window stays open. Changing the project or model rechecks which choices are available. Pass `--harness <id> --model <id>` and optional `--effort <id>` to start with those choices. Choose a local project and run location, or leave **No project** selected to create a scratch folder. Blood checks the configuration before requesting a worktree and again in the resulting checkout before opening a chat. If setup loses contact, Retry checks the same job. A prepared worktree can remain on disk if a later step fails. You can type a follow-up during setup. Retry keeps the original identifiers if a creation response is lost. A successful creation adds a real workspace to the sidebar.

In an interactive connection, eligible Codex and Claude Code questions appear in workspace chats and active bot conversations. Select choices with the mouse, the number keys, or Up and Down followed by Space. Left and Right move between questions. Return accepts the highlighted single choice or the current set of checkboxes. Choose **Other** for a text answer. Escape leaves that field, then returns to your draft. **Cancel** dismisses the question for the agent. In a growing Codex group, **Dismiss all** and **Submit** resolve the whole group. Blood rechecks the questions immediately before sending. The service can still add questions while the request is in flight.

Blood checks the turn and choices again before sending. If another client answers first, Blood refreshes the chat. If the response is lost, check the conversation before taking further action. Blood won’t automatically resend your answer.

For Claude Code tool permissions, review the provider’s summary, select **Allow** or **Deny**, then confirm. Claude’s Bash summary includes at most 80 characters from the first line. Allow applies to the entire request. For eligible Codex command requests in interactive chats, review the complete command and choose **Allow**, **Allow for session** or **Deny**. Pressing Return on a choice selects it. Confirm your choice separately using the button below it. Session approval can cover later commands. Blood checks that the command, choices and chat still match before sending your decision. Read-only mode hides the command.

For Codex file edits, review the supplied filename summary. The request can cover several files and does not include full paths or a patch. Choose **Allow** or **Deny**, then confirm with **Allow Edits** or **Deny Edits**. The decision applies to that request only. Read-only mode hides the summary.

Use the main Codevisor app for other permissions, setup, paused sessions and requests Blood cannot verify. Blood leaves long, multiline, potentially sensitive or abbreviated command requests there.

To continue a conversation, choose an idle chat with an established session and a completed or cancelled response. If the workspace list is still catching up to the first reply, Blood keeps checking until both views agree on the connected agent. Enter up to 24,000 UTF-8 bytes of plain text and press Return or choose Send. Blood rechecks the machine, workspace, checkout, session, configuration and queue before submitting. A draft stays local if the chat is unavailable, requires approval or cannot be verified. Remote machines and general slash commands are unavailable.

In New Chat and Side Chat, select a model and type `/` or `$` at the beginning of a word to find skills for that model and project. In an idle workspace chat, you can also search the agent’s session skills. Blood looks up Codevisor skills on demand. When names match, the agent’s version takes priority.

Search by name or invocation. Use the arrow keys, then press Tab or Return, or click a skill to insert it. Escape dismisses the list. You can keep editing before sending. Blood rechecks a leading skill against the selected model or session. Selecting a command takes the action described below and leaves any surrounding draft text in place.

In a connected chat with changes allowed, click the model or the settings beside it to search the choices offered by that chat’s harness. You can change the model, reasoning level and other available options without losing your draft. These controls affect this chat only. During a reply, the provider decides when a change takes effect. In read-only mode, the labels show the current model and reasoning level when available.

Blood checks the chat, active turn, queue and available choices again before applying a setting. Another client can still make a change between the last check and the server processing the request. Blood checks the result against a fresh copy of the chat and never repeats a change automatically. If a change is unconfirmed, check the current selection before trying again.

In an idle interactive chat with an established agent, choose **Set Chat Goal…** in the command palette or select `/goal` from the composer. Enter an objective and choose **Start Goal**. Blood checks the current agent, account and goal support before starting work. The command palette preserves any unsent chat draft.

For an existing chat goal, Blood shows its current objective, status, usage and elapsed time below the conversation. Read-Only connections can view this card. In interactive mode use **Pause**, **Resume**, **Edit** or **Clear**. Editing keeps the chat draft intact, and clearing requires confirmation. Blood verifies the current goal before sending a change and checks it again afterward. It never retries an uncertain change. Goal controls require an identified local agent, a current conversation and an empty queue. Only public plain text objectives up to 4 KiB are displayed.

To start a new chat or side chat in Plan mode, pick a Codex or Claude Code model and choose **/plan** in the composer. Select the Plan chip to turn it off. Codex Plan has full system access without command approvals. Claude Code Plan reads and plans before asking to make changes. Blood checks the agent’s mode and model before sending. If setup fails, the chat may already exist. Check its mode before sending again.

In an idle Codex or Claude Code chat, choose **Change Agent Mode…** or select `/plan` from the composer. If the transcript lacks the current mode, opening this chooser can reconnect the agent to check its permissions. Reviewing a plan or starting a goal can also require this check. Read the permissions, choose a mode and click **Switch Mode**. Plan permissions depend on the agent. Codex Plan has full system access without command approvals. Blood verifies the advertised modes again before submitting a change. No prompt is sent. Muse offers its own `/plan` skill instead. Selecting it inserts the skill into your draft so you can add instructions before sending.

When the current model offers Persistent reasoning, select `/persistent` from the composer to turn it on or off. Blood restores the prior effort for this chat and model when available. The command changes one setting without sending a prompt.

Review complete Codex and Claude Code plans in the chat. **Request Changes…** sends your feedback in Plan mode. **Keep Planning** clears a Codex proposal or asks Claude to keep refining the plan. Feedback is limited to 4,096 UTF-8 bytes and stays separate from your composer draft.

Choose **Implement Plan…** to inspect permissions, select a mode and confirm. For Codex, **Switch and Send** changes mode and sends “Implement the plan.” followed by any implementation notes. For Claude, **Switch and Respond** changes mode and answers the pending tool request. Claude accepts feedback when requesting changes. If a step fails, check the conversation and agent mode before continuing. Blood never retries the decision automatically. Read-only connections can view the proposal.

If the agent supports forking on this Mac or a connected machine outside a sandbox, choose **Fork Chat…** in the command palette or select `/fork` from the composer. Confirm to copy the current conversation to a new workspace on the same machine. Both workspaces use the same files. Your original draft stays in the first chat. If Blood can’t verify the new workspace, check the sidebar before trying again. A **Chat forked** divider marks where the conversations diverge.

When the agent advertises compaction, select `/compact` to summarize the chat. Blood sends the command by itself, keeping your draft and attachments in the composer. A **Context compacted** marker appears when the server confirms completion.

In an interactive local chat, type a follow-up while the agent is working. Return and the send button steer the current turn when the selected harness has advertised support for the current account. Otherwise they queue the message. Press ⌘Return to queue explicitly. Blood uses the capabilities from model discovery without starting a probe when you open a conversation.

**Queued** means the server has saved your message for later, including when it declined a steering request. **Steered** means the agent accepted the follow-up for the active turn. Both keep the composer editable. You can send another follow-up after the previous one is accepted. Each queued message keeps its own delivery status. Blood checks the agent and turn again before submitting. The server accepts prompts by session, so a question arriving between the final check and a steer can still receive that text. Choose ⌘Return when a follow-up must wait. If another client removes your queued message, Blood offers Restore draft and Dismiss after checking the conversation and the end of the turn.

Choose **Stop** to interrupt a verified local turn. Your draft stays in place and queued messages can still run. Blood checks the workspace, agent, turn and queue again before requesting cancellation. The server cancels by session, so the next turn can still start between that check and cancellation. Blood waits for the chat to update and never retries Stop automatically. If the reply is still running, check which turn is active before trying again.

In a verified interactive chat, drag a queued message onto another one to reorder them. Drop outside the list or press Escape to cancel. With a row focused, use ⌘↑ or ⌘↓ to move it one place. **Send Now** is available when the agent supports steering or the message is waiting on a tool. **Remove** withdraws a message.

Click a queued message to edit its text and attachments. Remove files with the × on each card, choose **+** to add files, or paste an image. Return or the checkmark saves. Escape cancels. Blood restores your previous draft, selection and attachments. If you keep typing during a save, your newer edits stay open.

If another client changes the message, use the down arrow to put your edits before your previous draft. Blood can keep files it still has locally. Files available only on the server stay with the queued message. The service can begin processing a message while a change is in flight. If the result is uncertain, check the chat before trying again.

With `--live`, Create registers the bot on this worktree’s local server without adding project access. The server can start a greeting immediately. If the reply is lost, keep the form open and choose Check Again. Blood checks the original bot ID, model settings and account without submitting another creation request. Closing the form ends recovery and does not undo a creation that already reached the server.

In Bots, choose an active local bot with an established session. The compact Message field accepts up to 8 KiB of text and supports attachments. Press Return to send or Shift-Return to insert a newline. A bot can accept a message while working. When a question or approval appears, resolve it before sending another message. The server chooses how to deliver it. Blood verifies the bot, session, harness account and checkout before submitting, including after an upload. Without `--live` the field is for drafts only.

If a receipt is lost, Retry checks conversation history, session detail and queued messages before resubmitting the original request. A changed destination or a gap in the available history can prevent retry. Pending requests and drafts are kept in memory only.

Choose **+ → Files** to attach up to ten files, or **Photos** to filter the system file picker for images. A message can contain files alone. The client holds a temporary copy of each selection until you remove it, delivery is confirmed or the app closes. Uploads require **Connect and Allow Changes** or a live development connection and an explicit send or queue edit. Retrying uses verified upload receipts from this run. The upload includes the file name and contents. The selected folder path stays local. Both clients shorten uploaded names over 210 UTF-8 bytes to leave room for server processing.

Use `--attachment <path>` on a worktree run or frame to open with a file already attached. Repeat it for more files. Frames accept up to 32 MiB per file and never upload. Add `--opening` to a New Chat frame with `--harness` and `--model` to inspect pending messages. Add `--lightbox` with an attached image to inspect the image viewer. The output includes the image and its filename.

When you select or capture a local worktree chat, Blood automatically requests thumbnails for up to eight recent images on its current page. It reads files up to 4 MiB from the verified local server and fits each thumbnail within 640×560 pixels. Larger or unavailable images keep their file labels. Click an image to load it in the full viewer. Use the arrow keys to browse other pictures in the same message. An image embedded using its verified attachment link appears only once.

Open an attached image to view it. Left and Right move through images in that message or draft. Double-click to zoom, then drag or scroll to pan. On macOS you can also pinch to zoom. Escape or ⌘W returns to the composer.

Click a supported text or PDF attachment in a workspace or active bot conversation on Mac to open Quick Look. Close the preview to remove its temporary copy. Use **Save As…** beside the filename to save a separate copy, then choose the folder button to reveal it in Finder. Select an archive, audio file or Office document to save it directly. Choose a new name with the same extension. Blood never overwrites an existing file. Both connection modes support these local exports up to 500 MiB.

On Mac, open a chat image or draft photo and choose **Mark Up**. Draw freehand or add arrows, rectangles and ovals. Use ⌘Z and ⇧⌘Z to undo and redo. Choose **Add to Chat** to attach a separate PNG to the active draft. The original stays unchanged. The copy remains local until you send the draft or submit a queue edit. Cancel discards the drawing. Markup requires an available attachment slot and a connection that allows changes.

Markup uses the first frame, fits the copy within 16 million pixels and accepts up to 128 strokes with 8,192 points in total. If the PNG exceeds the 32 MiB attachment limit, the drawing stays open.

Blood previews the first frame of a PNG, JPEG, WebP or GIF up to 32 MiB and 48 million pixels. The display copy fits within 2048 pixels per side. Download and **More → Save As…** save the original bytes to a new file with a matching extension. Choose another name if the file already exists. **More → Copy** puts the original frame on the clipboard as an oriented PNG up to 64 MiB.

If an agent stops with a retryable error, choose **Retry** under the response. Blood reuses the original visible message and its attachments and keeps your current draft intact. The failed response stays in the transcript. When a new response arrives, it appears below the earlier one.

Retry is available for supported local chats with an idle agent, an empty queue and a verified original prompt. Blood checks the chat, agent, account, model and checkout again before retrying. If the server’s reply is lost, choosing Retry again reuses the request identifier during this run. Blood never resends automatically.

The composer stays editable while the response is pending. The active conversation refreshes while the server reports ongoing work. A run of 160 failed or stale reads pauses refreshes until you reopen the chat. If delivery is uncertain, Retry checks for the original message and keeps the original identifiers. It can resubmit the message when the chat is unchanged. Restoring a blocked submission places the original text and attachments before any new edits, subject to the draft limits. If a queued message was edited elsewhere, choose Keep edit to use the delivered version or Restore original to put your version back into the draft. Retry information lasts until you close the app. Worktree drafts stay in memory.

## Verify a change

```sh
node apps/blood/dev.mjs check
node apps/blood/dev.mjs lint
node apps/blood/dev.mjs test
node --test apps/blood/*.test.mjs
```

The test command checks the app once before building native libraries and running tests. Fix any compiler errors it reports before retrying. Use `node apps/blood/dev.mjs test -k "native folder selection"` to run tests matching part of a name. Repeat `-k` or `--filter` for more names. An unfiltered run checks the full Blood suite.

On a Mac, check shared UI changes with both toolchains before shipping. Run the default suite with Blood 0.0.26 for Giftapfel. To exercise the portable UI used by Windows and Linux, set `BLOOD_BIN` to the absolute path of Blood 0.0.24, use its own cache, run `(cd apps/blood && "$BLOOD_BIN" pkg fetch)`, then run `node apps/blood/dev.mjs test --portable`. This runs the portable lint gate before compiling the tests on the Mac host. Use `node apps/blood/dev.mjs lint --portable` to run that gate alone. The preview workflow also checks each platform’s native packaging and window behavior.

## Render a frame

Run `node apps/blood/dev.mjs frame --output tmp/evidence/new.png` for an offline screenshot. See the [frame guide](parity/frames.md) for chat, worktree, Settings and appearance options.
