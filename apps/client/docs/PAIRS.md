# How close each screen is to the Swift app

How much of each picture of `./b compare` differs from the Swift app, in percent, light and dark. The aim is 3 % or less, or a reason in [REFERENCE.md](REFERENCE.md). Use the numbers to see where to look first. A row that is a point off turns everything under it red, and a number says nothing about why.

Both columns are from January 1, 2027, in the morning and in the evening. Some numbers of the evening are newer, from pull requests that changed those screens. Take them again with `./b compare` without names.

| Pair                           | Morning     | Evening     |                                                                |
| ------------------------------ | ----------- | ----------- | -------------------------------------------------------------- |
| `feed-compose`                 |             | 99.9 / 10.1 | Wanted: New Post follows a new design                          |
| `feed-mentions`                |             | 94.3 / 13.8 | Wanted: New Post follows a new design                          |
| `files-video`                  | 66.7 / 72.5 | 2.8 / 2.9   |                                                                |
| `bots-mascot`                  |             | 1.3 / 1.2   |                                                                |
| `settings-developer`           | 12.5 / 13.9 | 12.6 / 14.3 | Wanted: the version of the app stands under the update channel |
| `command-palette`              | 6.1 / 14.7  | 5.4 / 14.0  | Wanted: ours finds more, so it is taller                       |
| `sharing-details`              |             | 5.0 / 4.6   | Wanted: the details hang from their own button                 |
| `sharing-viewer`               |             | 1.3 / 1.4   |                                                                |
| `bots-edit`                    |             | 7.1 / 3.3   |                                                                |
| `settings-shortcuts`           | 11.0 / 10.4 | 6.1 / 6.0   | Wanted: ours lists more shortcuts                              |
| `chat-find`                    | 5.6 / 5.4   | 5.0 / 5.7   |                                                                |
| `chat-draft`                   | 4.3 / 6.2   | 3.7 / 5.5   |                                                                |
| `new-sandbox-log`              |             | 4.9 / 5.4   |                                                                |
| `inspector-harness`            | 6.3 / 6.6   | 3.7 / 3.6   |                                                                |
| `inspector-mirrors`            | 3.3 / 5.8   | 2.7 / 5.1   |                                                                |
| `pane-tree`                    | 6.3 / 6.7   | 4.9 / 5.1   |                                                                |
| `inspector-machine`            | 5.7 / 6.0   | 3.4 / 3.4   |                                                                |
| `inspector-media`              | 4.9 / 5.1   | 3.6 / 3.5   |                                                                |
| `settings-plugin-account-edit` | 5.3 / 3.6   | 5.0 / 3.0   |                                                                |
| `inspector-automation`         | 10.5 / 9.2  | 4.9 / 4.0   |                                                                |
| `settings-image-install`       | 5.0 / 4.0   | 4.9 / 3.9   |                                                                |
| `chat-model`                   |             | 4.7 / 4.6   |                                                                |
| `settings-plugin-account`      | 4.9 / 3.4   | 4.6 / 2.8   |                                                                |
| `chat-goal`                    | 5.3 / 5.7   | 4.3 / 4.5   |                                                                |
| `settings-general`             | 9.1 / 9.2   | 3.1 / 4.4   |                                                                |
| `settings-harnesses`           | 5.3 / 5.1   | 4.4 / 3.7   |                                                                |
| `inspector-files`              | 4.9 / 5.2   | 3.1 / 3.1   |                                                                |
| `inspector-info`               | 4.7 / 5.0   | 3.0 / 3.0   |                                                                |
| `pane-three`                   | 4.5 / 4.6   | 4.1 / 4.3   |                                                                |
| `inspector-links`              | 4.7 / 4.9   | 3.0 / 3.0   |                                                                |
| `pane-browser`                 | 4.2 / 4.5   | 3.9 / 4.2   |                                                                |
| `chat-done`                    | 4.7 / 5.0   | 3.0 / 3.0   |                                                                |
| `chat-plan`                    | 4.4 / 4.7   | 3.9 / 4.0   |                                                                |
| `new-project-menu`             | 4.2 / 4.6   | 3.6 / 3.9   |                                                                |
| `pane-two`                     | 4.1 / 4.2   | 3.7 / 3.9   |                                                                |
| `settings-plugin-catalog`      | 2.8 / 4.0   | 2.7 / 3.9   |                                                                |
| `new-sandbox-progress`         |             | 3.4 / 3.8   |                                                                |
| `pane-changes`                 | 44.4 / 22.2 | 3.8 / 3.4   |                                                                |
| `chat-terminal`                | 4.4 / 4.7   | 3.5 / 3.7   |                                                                |
| `inspector-output`             | 4.4 / 4.1   | 3.6 / 3.3   |                                                                |
| `new-location-menu`            | 3.9 / 4.1   | 3.6 / 3.3   |                                                                |
| `settings-plugin-notebook`     | 7.4 / 5.4   | 3.4 / 3.6   |                                                                |
| `settings-skill-edit`          | 3.2 / 3.0   | 3.6 / 2.6   |                                                                |
| `chat-read`                    | 4.3 / 4.5   | 3.4 / 3.5   |                                                                |
| `settings-notifications`       | 5.7 / 5.1   | 3.4 / 3.5   |                                                                |
| `chat-edit`                    | 5.7 / 6.0   | 3.4 / 3.4   |                                                                |
| `new-machine-menu`             | 4.0 / 4.7   | 3.1 / 3.4   |                                                                |
| `pane-editor`                  | 4.0 / 4.1   | 3.4 / 3.4   |                                                                |
| `pane-terminal`                | 3.6 / 3.8   | 3.2 / 3.4   |                                                                |
| `chat-todo`                    | 3.5 / 3.8   | 3.2 / 3.3   |                                                                |
| `new-branch-menu`              | 6.0 / 6.1   | 2.9 / 3.3   |                                                                |
| `settings-skill-create`        | 3.3 / 3.1   | 3.3 / 2.7   |                                                                |
| `chat-archived`                | 4.3 / 4.3   | 3.2 / 3.2   |                                                                |
| `chat-media`                   | 8.7 / 7.7   | 3.2 / 2.8   |                                                                |
| `chat-slash`                   | 6.5 / 7.2   | 3.1 / 3.2   |                                                                |
| `settings-projects`            | 4.4 / 4.1   | 3.0 / 3.2   |                                                                |
| `sidebar-archived`             |             | 3.2 / 3.2   |                                                                |
| `inspector-pr`                 | 5.1 / 5.1   | 3.0 / 3.1   |                                                                |
| `settings-harness-accounts`    | 4.7 / 5.1   | 3.0 / 3.1   |                                                                |
| `settings-voice`               | 3.8 / 4.1   | 3.0 / 3.1   |                                                                |
| `sidebar-hover`                |             | 3.0 / 3.1   |                                                                |
| `chat-calls`                   | 3.9 / 4.1   | 2.9 / 3.0   |                                                                |
| `feed`                         | 3.7 / 3.9   | 3.0 / 2.9   |                                                                |
| `settings-plugins`             | 3.2 / 3.0   | 3.0 / 2.6   |                                                                |
| `feed-thread`                  | 3.7 / 3.9   | 2.9 / 2.9   |                                                                |
| `inspector-tasks`              | 3.4 / 3.6   | 2.8 / 2.9   |                                                                |
| `settings-plugin-install`      | 8.9 / 6.9   | 2.9 / 2.8   |                                                                |
| `new-sandbox-full`             | 3.4 / 3.4   | 2.7 / 2.8   |                                                                |
| `settings-sandbox-login`       | 3.0 / 2.8   | 2.8 / 2.6   |                                                                |
| `new-sandbox-failed`           | 3.3 / 3.4   | 2.7 / 2.7   |                                                                |
| `settings-mcp-editor`          | 6.3 / 4.8   | 2.7 / 2.6   |                                                                |
| `bots-split`                   | 4.9 / 7.6   | 2.5 / 2.6   |                                                                |
| `chat-question`                | 5.1 / 5.2   | 2.5 / 2.6   |                                                                |
| `chat-working`                 | 3.4 / 3.6   | 2.5 / 2.6   |                                                                |
| `settings-machines`            | 4.9 / 4.2   | 2.5 / 2.6   |                                                                |
| `simulator-picker`             | 20.5 / 18.2 | 2.6 / 2.0   |                                                                |
| `chat-failed`                  | 3.0 / 3.2   | 2.5 / 2.5   |                                                                |
| `inspector-family`             | 3.3 / 3.5   | 2.5 / 2.5   |                                                                |
| `settings-skills`              | 2.6 / 2.6   | 2.4 / 2.5   |                                                                |
| `sidebar-machines`             |             | 2.4 / 2.5   |                                                                |
| `sidebar-projects`             |             | 2.4 / 2.5   |                                                                |
| `bots`                         | 3.8 / 4.1   | 2.3 / 2.4   |                                                                |
| `feed-post`                    |             | 2.4 / 2.4   |                                                                |
| `new-chat`                     | 3.0 / 3.0   | 2.3 / 2.4   |                                                                |
| `new-sandbox-linux`            | 3.0 / 3.0   | 2.3 / 2.4   |                                                                |
| `settings-project-new`         | 3.0 / 3.0   | 2.0 / 2.4   |                                                                |
| `sidebar-feed`                 | 2.9 / 3.0   | 2.4 / 2.4   |                                                                |
| `sidebar-offline`              | 3.0 / 3.0   | 2.3 / 2.4   |                                                                |
| `sidebar-sections`             |             | 2.4 / 2.4   |                                                                |
| `settings-machine-edit`        | 3.2 / 3.1   | 2.3 / 2.3   |                                                                |
| `settings-sandboxes`           | 3.2 / 2.7   | 2.2 / 2.3   |                                                                |
| `settings-skill-import`        | 2.7 / 2.7   | 2.3 / 2.2   |                                                                |
| `settings-harness-detail`      | 3.7 / 6.7   | 2.2 / 2.1   |                                                                |
| `settings-project-detail`      | 2.9 / 2.0   | 2.1 / 1.6   |                                                                |
| `simulator-settings`           | 16.8 / 16.1 | 2.1 / 1.7   |                                                                |
| `feed-empty`                   |             | 2.0 / 2.0   |                                                                |
| `settings-account`             | 2.9 / 2.1   | 2.0 / 2.0   |                                                                |
| `settings-provider-new`        | 2.5 / 2.1   | 2.0 / 1.4   |                                                                |
| `new-clone`                    | 3.1 / 3.5   | 1.9 / 1.8   |                                                                |
| `bots-conversation`            | 4.3 / 8.7   | 1.8 / 1.8   |                                                                |
| `files-image`                  | 2.0 / 1.3   | 1.8 / 1.1   |                                                                |
| `settings-cloud-email`         | 2.0 / 1.8   | 1.8 / 1.6   |                                                                |
| `settings-sandbox-profile`     | 2.9 / 2.3   | 1.8 / 1.8   |                                                                |
| `settings-updates`             | 4.5 / 4.1   | 1.8 / 1.8   |                                                                |
| `sidebar-collapsed`            |             | 1.7 / 1.8   |                                                                |
| `bots-thread`                  | 3.7 / 4.0   | 1.6 / 1.7   |                                                                |
| `new-folder`                   | 2.6 / 2.1   | 1.7 / 1.7   |                                                                |
| `settings-sandbox-new`         | 2.1 / 2.2   | 1.7 / 1.7   |                                                                |
| `new-project`                  | 2.8 / 2.5   | 0.9 / 0.8   |                                                                |
| `bots-new`                     | 3.8 / 3.9   | 1.2 / 1.1   |                                                                |
| `simulator-device`             | 17.9 / 15.2 | 1.2 / 0.4   |                                                                |
