# Pictures of the Swift Mac app

What the new client is compared with. `apps/client/docs/REFERENCE.md` says how to compare, this file how the pictures are made.

```sh
bun run build:macos
bun scripts/reference/capture.mjs chat-done --appearance light   # pictures go to tmp/reference/pictures
bun scripts/reference/publish.mjs                                # adds them to the branch swift-reference
```

- `world.mjs`, `records.mjs` and `transcripts.mjs` are the made-up machines, projects and chats, the same as in `apps/client/samples`. `server.mjs` answers the app from them, and the script prints each request it has no answer for. Use made-up names only: the pictures are public.
- `scenes.mjs` lists the pictures as tours. One start of the app goes through a tour and takes a picture at each stop.
- The app is a debug build with `CODEVISOR_REFERENCE` set (`apps/macos/Codevisor/PreviewContent/Reference`). It has its own home folder and stores nothing. Its window stays behind all others, never takes the keyboard, and looks as if it were in front.
- `stage.swift` presses controls through Accessibility and takes the picture with ScreenCaptureKit, over a plain grey wallpaper. Windows take no tint from the real one. The terminal needs both permissions.
- Take them on macOS 27. Glass looks different on 26. An app that another Mac built works too: `--app PATH`.

The branch `swift-reference` has no history in common with main. Never merge it.

## Finding a comparison

Run `./b compare --list` for available names, then `./b compare settings-general` for both themes. For a Swift-only entry supply a window image with `--light --picture FILE` or `--dark --picture FILE`. Settings uses its own window size. The sheet pictures include the parent window.

| Screen                                       | Name                                                                          | Who uses it                            |
| -------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------- |
| Completed and working chats                  | `chat-done`, `chat-working`                                                   | Transcript                             |
| Error and multiple-choice question           | `chat-failed`, `chat-question`                                                | Errors, composer                       |
| Plan and command approval                    | `chat-plan`, `chat-approval`                                                  | Composer, transcript                   |
| Goal and queued message                      | `chat-goal`                                                                   | Composer                               |
| Chat search and archived conversation        | `chat-find`, `chat-archived`                                                  | Transcript, sidebar                    |
| Image, film and image generation in progress | `chat-media`                                                                  | Files, composer                        |
| Model and effort pickers                     | `chat-model`, `chat-effort`                                                   | Composer                               |
| Thinking and grouped research tools          | `chat-thinking`, `chat-tools`                                                 | Transcript                             |
| Tool group, read, patch and test output      | `chat-calls`, `chat-read`, `chat-edit`, `chat-terminal`                       | Transcript                             |
| Expanded search, fetch and child agent       | `chat-search`, `chat-web`, `chat-agent`                                       | Transcript                             |
| Expanded to-do list                          | `chat-todo`                                                                   | Composer, transcript                   |
| Machines and Edit Machine                    | `settings-machines`, `settings-machine-edit`                                  | Settings, connections, shared controls |
| Cloud sign-in entry                          | `settings-account`                                                            | Settings, connections                  |
| General and permissions                      | `settings-general`                                                            | Settings, first launch                 |
| Notifications, keyboard shortcuts            | `settings-notifications`, `settings-shortcuts`                                | Settings, keyboard                     |
| Developer, including the Feed switch         | `settings-developer`                                                          | Settings, feed                         |
| No recent folders                            | `settings-project-new-empty`                                                  | Projects                               |
| Projects, detail and Add Project¹            | `settings-projects-empty`, `settings-project-detail`, `settings-project-new`  | Projects                               |
| Pi providers and sign-in                     | `settings-providers-empty`, `settings-provider-signin`                        | Settings, connections                  |
| Projects and storage                         | `settings-projects`                                                           | Projects                               |
| Sandbox profiles                             | `settings-sandboxes`                                                          | Sandboxes                              |
| Update Center                                | `settings-updates`                                                            | Updater                                |
| Skill library                                | `settings-skills`                                                             | Plugins                                |
| Empty lists                                  | `settings-skills-empty`, `settings-plugins-empty`, `settings-sandboxes-empty` | Plugins, sandboxes                     |
| Browse Plugins                               | `settings-plugin-catalog`                                                     | Plugins                                |
| Linux profile                                | `settings-sandbox-profile`                                                    | Sandboxes                              |
| Voice, shown through the developer feature   | `settings-voice`                                                              | Settings, bots                         |
| Orchard provider setup                       | `settings-sandbox-login`                                                      | Sandboxes                              |
| Preinstall Codevisor in a sandbox image      | `settings-image-install`                                                      | Sandboxes                              |
| Harness detail and Codex accounts            | `settings-harness-detail`, `settings-harness-accounts`                        | Settings, connections                  |
| Library install                              | `settings-plugin-install`                                                     | Plugins                                |
| Add and edit a plugin account                | `settings-plugin-account`, `settings-plugin-account-edit`                     | Plugins                                |
| Harness list                                 | `settings-harnesses`                                                          | Settings                               |
| Plugins and Notebook connection              | `settings-plugins`, `settings-plugin-notebook`                                | Plugins                                |
| New sandbox profile, vendor choice           | `settings-sandbox-new`, `settings-provider-new`                               | Sandboxes                              |
| New, edit and import a skill                 | `settings-skill-create`, `settings-skill-edit`, `settings-skill-import`       | Plugins                                |
| Add MCP under Plugins                        | `settings-mcp-editor`                                                         | Plugins                                |
| Email sign-in under Account                  | `settings-cloud-email`                                                        | Connections, first launch              |

¹ Swift uses a generic document icon for the sample folder because `/sample/orchard` does not exist on disk. Use a folder icon in the client.

General shows the permission grants of the capture Mac. Compare the layout independently of the grant values. Supply only inspected pairs to `publish.mjs --input FOLDER`. It preserves other pictures from the branch. Set `REFERENCE_COAUTHOR` to the model name to include it in the picture commit.

Swift has no separate Appearance, Feed or Simulators page in its Settings sidebar. The Feed switch is on Developer. An empty Plugins list in Swift leaves the Built-in Tools header directly above the Plugins header. Keep the empty state legible in the client.

The media fixture uses `ffmpeg` to extract a preview from the client sample video. The model and effort menus need a client window picture because the headless client omits these popups.
