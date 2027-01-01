# Mac behavior for the Blood client

Baseline `cd7dff35b` covers the [Mac app](../../../apps/macos/Codevisor) and [shared Swift](../../../packages/swift). Each row is an ownership boundary. Size reflects independent workflows and recovery paths. S covers one surface, M a workflow with variants, L several interacting workflows, XL a subsystem. Dependencies name contracts to agree on early. Owners can work in parallel.

The last column names the agent that builds an area in the new client. Ask the lead before you start one that is free, and change its owner here in your first pull request, so nothing gets built twice.

| Area                                                              | Size | Depends on                                            | Owner                                                |
| ----------------------------------------------------------------- | ---- | ----------------------------------------------------- | ---------------------------------------------------- |
| [Launch, onboarding and permissions](launch.md)                   | L    | Client storage, machines, updates                     | client-welcome, windows at launch: app-life          |
| [Window sizing, focus and feedback](window.md)                    | M    | Launch, layout, sidebar, inspector                    | app-life                                             |
| [Navigation sync and client storage](sync.md)                     | L    | Machines, launch                                      | client-foundation                                    |
| [Machines, connectivity and LAN](machines.md)                     | L    | Account, launch, updates                              | connection: client-foundation, page: client-settings |
| [Cloud account, sign-in and connected clients](account.md)        | L    | Launch, machines                                      | sign-in: client-foundation, page: client-settings    |
| [Settings navigation, privacy and local data](settings.md)        | M    | Launch, sync, machines                                | client-settings                                      |
| [Crash and error reports](errors.md)                              | L    | Settings, release metadata, window loop               | client-errors                                        |
| [Sidebar, workspaces and history](sidebar.md)                     | L    | Navigation sync, layouts, chat status, bots           | client-sidebar, Bots: client-bots                    |
| [Projects, new chat and worktrees](projects.md)                   | L    | Machines, sandboxes, composer, sync                   | client-projects, page: client-settings               |
| [Tabs, splits, floating panes and focus](layout.md)               | XL   | Navigation sync, sidebar, pane owners                 | client-layout                                        |
| [Inspector, agents, tasks and automations](inspector.md)          | L    | Layout, sessions, machines, files, plugins            | client-inspector                                     |
| [Child agents and subagent viewers](agents.md)                    | M    | Sessions, sidebar, layout, inspector, bots            | client-inspector                                     |
| [Session delivery, steering and queue](sessions.md)               | XL   | Machines, sync, composer, transcript                  | client-foundation                                    |
| [Composer, attachments and pickers](composer.md)                  | L    | Projects, sessions, harnesses, files, skills          | client-composer                                      |
| [Questions, approvals, setup cards and goals](questions.md)       | M    | Sessions, composer, transcript, plugin accounts       | client-welcome                                       |
| [Transcript, find, selection and rich output](transcript.md)      | XL   | Sessions, files, plugin panes, questions              | client-transcript                                    |
| [Bots, mascots and threads](bots.md)                              | L    | Projects, sessions, sandboxes, layout, voice          | client-bots                                          |
| [Feed, posts and replies](feed.md)                                | M    | Machines, file transfers, agents, preferences         | client-feed                                          |
| [File tree, search and transfers](files.md)                       | M    | Inspector, machines, editor                           | client-files                                         |
| [Editor, drafts and conflicts](editor.md)                         | M    | Files, layout, previews                               | client-files                                         |
| [Lightbox, media, markup and downloads](previews.md)              | L    | Files, composer, browser                              | client-files                                         |
| [Git changes and diff review](review.md)                          | M    | Files, layout, projects                               | client-files                                         |
| [Terminal and shell continuity](terminal.md)                      | M    | Machines, layout, projects                            | client-files                                         |
| [Chromium browser and downloads](browser.md)                      | L    | Machines, layout, client control                      | client-files                                         |
| [Plugin panes, inline apps and live previews](plugin-panes.md)    | M    | Plugins, layout, transcript, screen sharing           | client-plugins, on the browser pane’s engine         |
| [Screen sharing, host and remote desktops](screen-sharing.md)     | XL   | Machines, permissions, layout, terminal               | client-desktops                                      |
| [Apple simulator panes](simulators.md)                            | M    | Machines, screen sharing, layout                      | client-simulators                                    |
| [Computer Use controls, live view and recording](computer-use.md) | L    | Permissions, machines, sessions, screen sharing       | client-control                                       |
| [Agent-directed window and workspace control](client-control.md)  | M    | Layout, sidebar, settings, machines                   | client-control                                       |
| [Sandboxes, profiles, backups and restore](sandboxes.md)          | XL   | Machines, cloud account, projects, harnesses, updates | client-sandboxes (started by client-settings)        |
| [Harness installation, profiles and sign-in](harnesses.md)        | L    | Machines, sync, updates, composer                     | client-settings                                      |
| [Plugin catalog, accounts, MCP and events](plugins.md)            | XL   | Machines, sync, account, permissions                  | client-plugins                                       |
| [Skills library and remote import](skills.md)                     | M    | Machines, sync, composer                              | client-plugins                                       |
| [Attention, notifications and sounds](notifications.md)           | M    | Sessions, sidebar, settings, menu bar                 | client-welcome                                       |
| [Voice previews and bot calls](voice.md)                          | M    | Bots, machines, settings, audio permissions           | client-errors                                        |
| [Command palette, menus and keyboard navigation](commands.md)     | M    | Sidebar, layout, focused surfaces                     | client-keyboard                                      |
| [Menu bar, Dock and app lifetime](menu-bar.md)                    | S    | Launch, settings, notifications, updates              | app-life                                             |
| [Updates, restart and release handoff](updates.md)                | L    | Launch, machines, sessions, harnesses, sandboxes      | updater, page: client-settings                       |

## Using the inventory

Pick an area, agree on its dependencies, then run the parity check against the replacement. Linked tests describe related edge cases. Source links resolve from the repository root. “Reconsider” marks a review question. Keep the behavior until a change is agreed.

- Client preferences live in the app’s client SQLite database. System defaults, Keychain, server records and account sync have different lifetimes. See [storage and reconciliation](sync.md) and the [release handoff](../UPDATE-PATH.md).
- Route suffixes inherit the preceding base. Braces denote a parameter or a comma-separated choice. The [machine event stream](sync.md) and [session stream](sessions.md) have separate cursors. A capability can be absent on an older host.
- For each area try a fresh profile, restored state, disconnection during a change, recovery, a narrow window and long content. Repeat navigation by keyboard. Verify that archived or unavailable targets cannot perform active operations. Exercise feature switches both ways.

## Settings destinations

| Group            | Owners                                                                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Account and work | [Account](account.md), [Machines](machines.md), [Projects](projects.md) including [storage moves](settings.md), [Sandboxes](sandboxes.md) |
| App              | [General](settings.md), [Updates](updates.md), [Notifications](notifications.md), [Shortcuts](commands.md)                                |
| Integrations     | [Harnesses](harnesses.md), [Plugins](plugins.md), [Skills](skills.md), [Voice](voice.md) when enabled                                     |
| Experimental     | [Developer](settings.md)                                                                                                                  |
