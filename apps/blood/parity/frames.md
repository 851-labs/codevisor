# Render a Blood frame

Use the same Blood layout and native renderer in an offscreen surface. This opens no visible window and needs no desktop recording permission. The PNG contains only client content. Native title bar buttons and text cursor state can differ from a live window.

For a Settings or worktree frame, add `--hover 124,169` to place a virtual pointer at that position in logical points from the top left. Choose whole numbers inside every variant. This shows rollover controls without clicking or moving the mouse. The frame uses read-only actions, so live-only controls such as Archive are absent.

To capture General with default local preferences, use `node apps/blood/dev.mjs frame --settings --output tmp/evidence/settings-blood.png --variant 780x560:dark`. Add `--section shortcuts` to capture the keyboard reference. Both views run offline at 900×612 by default. Settings accepts sizes from 780×560 through 2560×1600 and cannot be combined with worktree or composer options.

```sh
mkdir -p tmp/evidence
node apps/blood/dev.mjs frame --output tmp/evidence/new.png
node apps/blood/dev.mjs frame --no-build --worktree --tab "$SESSION_ID" --hide-sidebar --output tmp/evidence/reply.png
```

Add `--new-tab tab`, `--new-tab right` or `--new-tab below` to a worktree chat or file frame to capture the focused picker. Use `--side-chat tab`, `--side-chat right` or `--side-chat below` instead to show an empty draft in a verified workspace. These frames use a local layout and never start a session.

For a registered workspace image, use `--worktree --tab "file:$PANE_ID"`. To preview another image in that file’s directory, use a visible filename without a path. The renderer creates a temporary tab in memory and checks the anchor and image again before publishing.

```sh
node apps/blood/dev.mjs frame --worktree --tab "file:$PANE_ID" --open-image chart.png --inspector --output tmp/evidence/image-blood.png
```

To capture a chat beside a file, use `node apps/blood/dev.mjs frame --worktree --tab "$SESSION_ID" --split-with "file:$PANE_ID" --output tmp/evidence/split-blood.png`. For two files, replace the session ID with `file:$LEFT_PANE_ID`. Choose distinct tabs in the same checkout. The left pane starts focused. Replace `--split-with` with `--float-with` to place the file over the focused pane. You can combine this with `--inspector`, `--hide-sidebar` and `--variant`.

Add `--updates` to a worktree frame for New Chat, Bots, or an active chat or file tab to show the read-only local report. Hidden and compact sidebar frames skip the report unless you request the drawer, command palette or Updates window.

Add `--archive` to a worktree frame with a selected eligible tab to show its Archive or Restore confirmation. Frames can only request a review. They cannot submit it.

Capture the focused name field with `frame --worktree --tab "$SESSION_ID" --rename` and a fresh `--output` path. A file pane ID with the `file:` prefix also works. A frame can show live commands and dialogs without submitting edits.

Add `--palette` to a worktree frame for New Chat, a local chat, a file tab or the Bots view to open the command palette without running a command. Use `--palette-query "side"` with `--palette` to filter the visible results. The query accepts up to 256 UTF-8 bytes on one line. Omit inspector, drawer, preview, thread, draft and model picker options.

On a New Chat worktree frame, add `--project "$PROJECT_ID"` to select a local project by UUID. Add `--locations` to inspect the run-location menu for a Git project. Capturing the menu creates no worktrees.

Use `frame --worktree --new-project` to inspect the empty Add Project sheet or `frame --worktree --clone-repository` for the blank Clone Repository form. Both clients skip folder recommendations, Git access checks, cloning and registration for these captures.

Omit `--tab` for New Chat. Add `--projects` to `frame --worktree` to inspect the searchable project picker with its current favorites. For real data use `--worktree` with an active local session ID or `file:<pane-id>`. Add `--inspector` for that tab's Files panel or `--info` for Info. The Info panel also works with `--bots` and an optional `--thread <uuid>`. In the app, expand Details to see the project, available Git metadata, workspace size and machine. Click a row to copy its value. To compare compact drawers, use `--size 640x600` with `--sidebar-drawer`, `--inspector` or `--info`. The sidebar collapses below 720 points and the inspector below 960. Narrowing a live window leaves the document visible until you ask for a drawer with ⌘B or ⌥⌘B. Rendering reads the selected development data and writes it to the specified new file. Keep private captures outside version control.

Capture the first active local conversation or the empty bot list with `node apps/blood/dev.mjs frame --worktree --bots --output tmp/evidence/bots-blood.png`. Add `--thread <uuid>` for a thread linked from the loaded conversation. For the active bot, add `--draft-stdin` or `--attachment <path>` to exercise the compact composer. These options cannot be combined with a thread. Bot frames accept window and sidebar options and can include private messages.

Comparison frames default to light regardless of the desktop appearance. Pass `--dark` in either client for a dark frame.

For matching New Chat frames in both clients, pass `--worktree --harness <id> --model <id>` and optionally `--effort <id>`. Use IDs offered by the local development machine. Frames with an explicit selection request the chosen harness and its model-specific settings. Append `--models` to open the chooser and discover all providers. To inspect the selected model’s settings instead, add `--parameters` to a frame with `--harness` and `--model`. It requires at least one available choice. You can also pass `--worktree --models` alone to see the unselected state. To render a multiline draft in Blood, pipe UTF-8 text to `frame --draft-stdin` on New Chat or a chat tab. The frame never submits a message.

Use `node apps/blood/dev.mjs frame --worktree --harnesses --output tmp/evidence/harnesses.png` to capture the read-only Harnesses panel.

Add `--opening` with `--draft-stdin --harness <id> --model <id>` to see the first message and the follow-up composer during setup. Supply a plain prompt of up to 8 KiB. No chat is created or prompt sent. Use a separate frame for `--models`.

Capture the focused Go to Line dialog with `node apps/blood/dev.mjs frame --worktree --tab "file:$PANE_ID" --go-to-line --output tmp/evidence/line-blood.png`.

To capture Find, pipe one nonblank UTF-8 line of up to 512 bytes without a trailing newline. Use an active chat ID or `--tab "file:$PANE_ID"`. A file capture selects the first match when available. The query appears in the PNG.

```sh
printf '%s' 'ready' | node apps/blood/dev.mjs frame --worktree --tab "$SESSION_ID" --find-stdin --output tmp/evidence/find-blood.png
```

Use `--preview` for a Markdown file. To exercise an assistant or Markdown link, add `--follow 'Guide.md#L42'` with its exact destination from the chat or preview. Rendering fails without a matching verified file link.

Use `--worked "$ITEM_ID"` to expand an assistant turn in the selected chat. Add `--tools` to expand its tool groups too. To include one result in the image, add `--tool-result 3` for the third grouped call, counting from one across the expanded groups. Calls without available output count toward the position. Choose a turn with test data suitable for sharing. The viewer checks the turn's revision before displaying details. Add `--above-bottom 140` to scroll up by 140 logical points after layout. Rust accepts the same options.

Capture several display settings with one worktree read. Each `--variant` adds a sibling PNG with its size, scale and theme in the name, such as `picker-blood-620x540-1x-dark.png`. Omitted scale and theme inherit from the first image.

```sh
node apps/blood/dev.mjs frame --worktree --projects --output tmp/evidence/picker-blood.png \
  --variant 620x540:dark --variant 1280x820@2x --variant 959x638 --variant 960x638
```

Both clients accept up to eight distinct views and 67,108,864 physical pixels in total. Use fresh output paths. A failed render publishes no images. The client rechecks the server and installation before publishing each PNG. On a later verification or filename conflict, previously published images remain in place.

Use `--timings` to report initialization, preparation, rendering and file output.

The default is `--size 1280x820 --scale 1`. Use `--scale 2` for a Retina reference. For comparisons, use the [Blood screenshot tool](README.md). Match the machine, sidebar state, project, model, reasoning selection and display scale before comparing windows.
