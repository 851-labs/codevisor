# Mac behavior for the Blood client

Baseline [cd7dff35b](../../../apps/macos/Codevisor) and [shared Swift](../../../packages/swift). Each row is an ownership boundary. Size reflects independent workflows and recovery paths. S covers one surface, M a workflow with variants, L several interacting workflows, XL a subsystem. Dependencies name contracts to agree on early. Owners can work in parallel.

| Area                                                              | Size | Depends on                                            |
| ----------------------------------------------------------------- | ---- | ----------------------------------------------------- |
| [Sidebar, workspaces and history](sidebar.md)                     | L    | Navigation sync, layouts, chat status, bots           |
| [Navigation sync and client storage](sync.md)                     | L    | Machines, launch                                      |
| [Tabs, splits, floating panes and focus](layout.md)               | XL   | Navigation sync, sidebar, pane owners                 |
| [Projects, new chat and worktrees](projects.md)                   | L    | Machines, sandboxes, composer, sync                   |
| [Composer, attachments and pickers](composer.md)                  | L    | Projects, sessions, harnesses, files, skills          |
| [Session delivery, steering and queue](sessions.md)               | XL   | Machines, sync, composer, transcript                  |
| [Transcript, find, selection and rich output](transcript.md)      | XL   | Sessions, files, plugin panes, questions              |
| [Questions, approvals, setup cards and goals](questions.md)       | M    | Sessions, composer, transcript, plugin accounts       |
| [Bots, mascots and threads](bots.md)                              | L    | Projects, sessions, sandboxes, layout, voice          |
| [Feed, posts and replies](feed.md)                                | M    | Machines, file transfers, agents, preferences         |
| [Inspector, agents, tasks and automations](inspector.md)          | L    | Layout, sessions, machines, files, plugins            |
| [File tree, search and transfers](files.md)                       | M    | Inspector, machines, editor                           |
| [Editor, drafts and conflicts](editor.md)                         | M    | Files, layout, previews                               |
| [Lightbox, media, markup and downloads](previews.md)              | L    | Files, composer, browser                              |
| [Git changes and diff review](review.md)                          | M    | Files, layout, projects                               |
| [Terminal and shell continuity](terminal.md)                      | M    | Machines, layout, projects                            |
| [Chromium browser and downloads](browser.md)                      | L    | Machines, layout, client control                      |
| [Plugin panes, inline apps and live previews](plugin-panes.md)    | M    | Plugins, layout, transcript, screen sharing           |
| [Machines, connectivity and LAN](machines.md)                     | L    | Account, launch, updates                              |
| [Screen sharing, host and remote desktops](screen-sharing.md)     | XL   | Machines, permissions, layout, terminal               |
| [Apple simulator panes](simulators.md)                            | M    | Machines, screen sharing, layout                      |
| [Sandboxes, profiles, backups and restore](sandboxes.md)          | XL   | Machines, cloud account, projects, harnesses, updates |
| [Launch, onboarding and permissions](launch.md)                   | L    | Client storage, machines, updates                     |
| [Cloud account, sign-in and connected clients](account.md)        | L    | Launch, machines                                      |
| [Settings navigation, privacy and local data](settings.md)        | M    | Launch, sync, machines                                |
| [Harness installation, profiles and sign-in](harnesses.md)        | L    | Machines, sync, updates, composer                     |
| [Plugin catalog, accounts, MCP and events](plugins.md)            | XL   | Machines, sync, account, permissions                  |
| [Skills library and remote import](skills.md)                     | M    | Machines, sync, composer                              |
| [Attention, notifications and sounds](notifications.md)           | M    | Sessions, sidebar, settings, menu bar                 |
| [Voice previews and bot calls](voice.md)                          | M    | Bots, machines, settings, audio permissions           |
| [Menu bar, Dock and app lifetime](menu-bar.md)                    | S    | Launch, settings, notifications, updates              |
| [Command palette, menus and keyboard navigation](commands.md)     | M    | Sidebar, layout, focused surfaces                     |
| [Agent-directed window and workspace control](client-control.md)  | M    | Layout, sidebar, settings, machines                   |
| [Computer Use controls, live view and recording](computer-use.md) | L    | Permissions, machines, sessions, screen sharing       |
| [Updates, restart and release handoff](updates.md)                | L    | Launch, machines, sessions, harnesses, sandboxes      |
