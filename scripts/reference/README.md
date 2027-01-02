# Pictures of the Swift Mac app

What the new client is compared with. `apps/client/docs/REFERENCE.md` says how to compare, this file how the pictures are made.

```sh
bun run build:macos
bun scripts/reference/capture.mjs chat-done --appearance light   # pictures go to tmp/reference/pictures
bun scripts/reference/publish.mjs                                # adds them to the branch swift-reference
```

- `world.mjs`, `records.mjs` and `transcripts.mjs` are the made-up machines, projects and chats, the same as in `apps/client/samples`. `server.mjs` answers the app from them, and the script prints each request it has no answer for. Use made-up names only: the pictures are public.
- The sidebar and transcript share a frozen working time of 1m 48s. Main-window tours wait for seven updates (one app, two servers and four harnesses) before any steps, including deliberate disconnects. Rebuild the debug app when the launcher's update check reports a missing response.
- `sidebar-hover` forces the picker workspace and emojis group into their Swift hover states together without moving the pointer.
- `scenes.mjs` lists the pictures as tours. One start of the app goes through a tour and takes a picture at each stop.
- The app is a debug build with `CODEVISOR_REFERENCE` set (`apps/macos/Codevisor/PreviewContent/Reference`). It has its own home folder and stores nothing. Its window stays behind all others, never takes the keyboard, and looks as if it were in front.
- `stage.swift` presses controls through Accessibility and takes the picture with ScreenCaptureKit, over a plain grey wallpaper. Windows take no tint from the real one. The terminal needs both permissions.
- Take them on macOS 27. The sidebar, the toolbar and the corners look different on 26, as `apps/client/docs/REFERENCE.md` says. An app that another Mac built works too: `--app PATH`.
- `--inactive` shows the window as somebody sees it who works in another app. `--desktop colorful` puts a colorful picture behind it and keeps the tint that macOS mixes into a dark window. The tint comes from the real picture of the desktop and the place of the window, so such a picture belongs to one Mac. Use it to look, and don't publish it.

## Scrolling back through a long chat

`bun scripts/reference/scroll.mjs` starts the new client without a window on a chat of 5,000 messages, flings back through it while an answer is being written, and tells how many messages that reached and what the frames took. `--late 150` lets each answer of the server take 150 ms, and `--fast` goes to the first message. `long-chat.mjs` has the messages. Any machine of the stand-in server has such a chat with `messages: 5000`, so the Swift app can be tried on the same one.

The branch `swift-reference` has no history in common with main. Never merge it.

## Finding a comparison

The table includes planned captures. Run `./b compare --list` for available names, then `./b compare settings-general` for both themes. For a Swift-only entry supply a window image with `--light --picture FILE` or `--dark --picture FILE`. Settings uses its own window size. The sheet pictures include the parent window.

| Screen                                                                                            | Name                                                                          | Who uses it                            |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------- |
| Sidebar grouping and machine offline                                                              | `sidebar-machines`, `sidebar-projects`, `sidebar-offline`                     | Sidebar                                |
| Pinned workspace, Later and empty Ideas                                                           | `sidebar-sections`                                                            | Sidebar                                |
| Archived selection and collapsed projects                                                         | `sidebar-archived`, `sidebar-collapsed`                                       | Sidebar                                |
| Workspace and group hover together                                                                | `sidebar-hover`                                                               | Sidebar                                |
| Inspector parent and child chats                                                                  | `inspector-family`                                                            | Inspector                              |
| Background task and output                                                                        | `inspector-tasks`, `inspector-output`                                         | Inspector                              |
| Synced mirror, timer and pull request                                                             | `inspector-mirrors`, `inspector-automation`, `inspector-pr`                   | Inspector                              |
| Connection and cached history                                                                     | `chat-reconnecting`, `chat-syncing`, `chat-offline`                           | Transcript                             |
| Older messages, empty chat and removed tab                                                        | `chat-older`, `chat-empty`, `chat-removed`                                    | Transcript, panes                      |
| Launch progress and completion                                                                    | `launch-harnesses`, `launch-projects`, `launch-models`, `launch-ready`        | Setup                                  |
| Git and access prompts                                                                            | `setup-git`, `setup-folder`, `setup-disk`, `setup-keyboard`                   | Setup                                  |
| Account prompts                                                                                   | `setup-github`, `setup-account`, `setup-harness`                              | Setup                                  |
| Command palette                                                                                   | `command-palette`                                                             | Navigation                             |
| Feed and thread                                                                                   | `sidebar-feed`, `feed`, `feed-thread`, `feed-empty`, `feed-post`              | Feed                                   |
| Feed composer                                                                                     | `feed-compose`, `feed-mentions`                                               | Feed                                   |
| Long draft at the scroll limit                                                                    | `chat-draft`                                                                  | Composer                               |
| Slash commands                                                                                    | `chat-slash`                                                                  | Composer                               |
| New Chat and selectors                                                                            | `new-chat`, `new-project-menu`, `new-machine-menu`, `new-location-menu`       | Projects, composer                     |
| Base branch in Project Settings                                                                   | `new-branch-menu`                                                             | Projects                               |
| Add Project on Mac Studio                                                                         | `new-project`, `new-clone`, `new-folder`                                      | Projects                               |
| Sandbox choices                                                                                   | `new-sandbox-full`, `new-sandbox-linux`                                       | Sandboxes                              |
| Sandbox start, log and retry with Send                                                            | `new-sandbox-progress`, `new-sandbox-log`, `new-sandbox-failed`               | Sandboxes                              |
| Worktree setup                                                                                    | `new-worktree-running`, `new-worktree-failed`                                 | Projects                               |
| Bots, conversation, thread and split                                                              | `bots`, `bots-conversation`, `bots-thread`, `bots-split`                      | Bots, panes                            |
| Swift quirk. Pixel says “No messages yet” while its conversation is visible. Ignore the subtitle. | `bots-conversation`                                                           | Bots, sidebar                          |
| Bot editors                                                                                       | `bots-new`, `bots-edit`, `bots-mascot`                                        | Bots                                   |
| Terminal and browser                                                                              | `pane-terminal`, `pane-browser`                                               | Terminal, browser                      |
| Editor and changes                                                                                | `pane-editor`, `pane-tree`, `pane-changes`                                    | Editor, files, review                  |
| Mixed media lightbox                                                                              | `files-image`, `files-video`                                                  | Files, inspector                       |
| Separate file panes                                                                               | `pane-image`, `pane-video`                                                    | Files                                  |
| Split headers                                                                                     | `pane-two`, `pane-three`                                                      | Panes                                  |
| Screen sharing and diagnostics                                                                    | `sharing-viewer`, `sharing-details`                                           | Screen sharing                         |
| Simulator and device picker                                                                       | `simulator-device`, `simulator-picker`, `simulator-settings`                  | Simulators                             |
| Allow Computer Use                                                                                | `computer-use`                                                                | Setup                                  |
| Completed and working chats                                                                       | `chat-done`, `chat-working`                                                   | Transcript                             |
| Error and multiple-choice question                                                                | `chat-failed`, `chat-question`                                                | Errors, composer                       |
| Plan and command approval                                                                         | `chat-plan`, `chat-approval`                                                  | Composer, transcript                   |
| Goal and queued message                                                                           | `chat-goal`                                                                   | Composer                               |
| Chat search and archived conversation                                                             | `chat-find`, `chat-archived`                                                  | Transcript, sidebar                    |
| Image, film and image generation in progress                                                      | `chat-media`                                                                  | Files, composer                        |
| Model and effort pickers                                                                          | `chat-model`, `chat-effort`                                                   | Composer                               |
| Thinking and grouped research tools                                                               | `chat-thinking`, `chat-tools`                                                 | Transcript                             |
| Tool group, read, patch and test output                                                           | `chat-calls`, `chat-read`, `chat-edit`, `chat-terminal`                       | Transcript                             |
| Expanded search, fetch and child agent                                                            | `chat-search`, `chat-web`, `chat-agent`                                       | Transcript                             |
| Expanded to-do list                                                                               | `chat-todo`                                                                   | Composer, transcript                   |
| Machines and Edit Machine                                                                         | `settings-machines`, `settings-machine-edit`                                  | Settings, connections, shared controls |
| Cloud sign-in entry                                                                               | `settings-account`                                                            | Settings, connections                  |
| General and permissions                                                                           | `settings-general`                                                            | Settings, first launch                 |
| Notifications, keyboard shortcuts                                                                 | `settings-notifications`, `settings-shortcuts`                                | Settings, keyboard                     |
| Developer, including the Feed switch                                                              | `settings-developer`                                                          | Settings, feed                         |
| No recent folders                                                                                 | `settings-project-new-empty`                                                  | Projects                               |
| Projects, detail and Add Project¹                                                                 | `settings-projects-empty`, `settings-project-detail`, `settings-project-new`  | Projects                               |
| Pi providers and sign-in                                                                          | `settings-providers-empty`, `settings-provider-signin`                        | Settings, connections                  |
| Projects and storage                                                                              | `settings-projects`                                                           | Projects                               |
| Sandbox profiles                                                                                  | `settings-sandboxes`                                                          | Sandboxes                              |
| Update Center                                                                                     | `settings-updates`                                                            | Updater                                |
| Skill library                                                                                     | `settings-skills`                                                             | Plugins                                |
| Empty lists                                                                                       | `settings-skills-empty`, `settings-plugins-empty`, `settings-sandboxes-empty` | Plugins, sandboxes                     |
| Browse Plugins                                                                                    | `settings-plugin-catalog`                                                     | Plugins                                |
| Linux profile                                                                                     | `settings-sandbox-profile`                                                    | Sandboxes                              |
| Voice, shown through the developer feature                                                        | `settings-voice`                                                              | Settings, bots                         |
| Orchard provider setup                                                                            | `settings-sandbox-login`                                                      | Sandboxes                              |
| Preinstall Codevisor in a sandbox image                                                           | `settings-image-install`                                                      | Sandboxes                              |
| Harness detail and Codex accounts                                                                 | `settings-harness-detail`, `settings-harness-accounts`                        | Settings, connections                  |
| Library install                                                                                   | `settings-plugin-install`                                                     | Plugins                                |
| Add and edit a plugin account                                                                     | `settings-plugin-account`, `settings-plugin-account-edit`                     | Plugins                                |
| Harness list                                                                                      | `settings-harnesses`                                                          | Settings                               |
| Plugins and Notebook connection                                                                   | `settings-plugins`, `settings-plugin-notebook`                                | Plugins                                |
| New sandbox profile, vendor choice                                                                | `settings-sandbox-new`, `settings-provider-new`                               | Sandboxes                              |
| New, edit and import a skill                                                                      | `settings-skill-create`, `settings-skill-edit`, `settings-skill-import`       | Plugins                                |
| Add MCP under Plugins                                                                             | `settings-mcp-editor`                                                         | Plugins                                |
| Email sign-in under Account                                                                       | `settings-cloud-email`                                                        | Connections, first launch              |

¹ Swift uses a generic document icon for the sample folder because `/sample/orchard` does not exist on disk. Use a folder icon in the client.

General shows the permission grants of the capture Mac. Compare the layout independently of the grant values. Supply only inspected pairs to `publish.mjs --input FOLDER`. It preserves other pictures from the branch. Set `REFERENCE_COAUTHOR` to the model name to include it in the picture commit.

Swift has no separate Appearance, Feed or Simulators page in its Settings sidebar. The Feed switch is on Developer. An empty Plugins list in Swift leaves the Built-in Tools header directly above the Plugins header. Keep the empty state legible in the client.

The media fixture uses `ffmpeg` to extract a preview from the client sample video. The model and effort menus need a client window picture because the headless client omits these popups.

Swift treats the sample `picker.ts` as a video and shows an unavailable player. Use `README.md` for the editor comparison.

The finished chat in `chat-draft` uses an undoable edit with 20 lines and no final newline. The caret belongs after `Draft line 20`. Verify that the last line is visible before publishing.

New Chat uses Run location to choose between the project directory and a new worktree. Swift puts the base branch picker under Projects. The clone and folder sheets target the made-up Mac Studio. The browser opens a page on the reference server’s own loopback port. The terminal replays the sample test output without running a shell.

The device tours use the client sample color charts. The viewer uses the Swift toolbar and diagnostics cards with synthetic metrics. No live endpoint is attached, so controls that require a connection may be absent. The Computer Use sheet uses the app’s preview permission values. Never interact with system permission dialogs.

The Swift browser loads the Emoji picker on an isolated loopback port. The client sample currently shows a localhost:3000 placeholder in that tab.
