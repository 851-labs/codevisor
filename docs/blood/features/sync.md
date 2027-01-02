# Navigation sync and client storage

## Left

- [ ] On a Mac, wake from real sleep while the client is waiting to reconnect and check that it retries immediately. The shared virtual Mac was kept awake.

## Following edits while disconnected

The window opens with the last workspaces it saw on each machine. Tabs and splits are in [layout](layout.md), the switch from the Swift app is in [launch](launch.md).

What was read waits in the same list as renames and archives, for chats in the sidebar and for bots. The sidebar, current page, search by typing and the Parent card all use the same local workspace name. On Linux an offline rename showed in a child’s inspector before the machine got it. Typing the new name selected the parent, including through a restart with an older listing.

The client carries sidebar preferences, section positions and membership to the other servers. In a two-server trial, a change on the second machine reordered two sections in the open window. While disconnected, the two clients pinned different workspaces. Reconnecting kept the later choice and both servers reported identical keys, values and dates.

Machines check for a change of network or time asleep at most 200 ms apart while waiting to reconnect. The button can interrupt that wait directly. On Linux the network monitor subscribes to address, interface and route changes. Windows watches interfaces, and macOS watches network paths and wake notifications.

On macOS 26.6.2 a loopback server returned HTTP 503 until the client reached its five-second retry interval. Adding a temporary IPv4 address to the active interface brought the next request forward to 342 ms after the change. Removing just that address during another wait triggered a request after 190 ms. The original connection stayed up.

In an isolated Linux guest the full client retried 20 ms after resuming from suspend and 40 ms after an interface gained an address. The scratch server supplied navigation and the client opened the event stream. These are individual guest measurements with a 10 ms clock resolution. The macOS and Windows adapters still need their own live platform checks.

## Settings on all machines

Each machine merges the settings and feature-flags lists separately. Local changes go through the profile store before they leave the computer. The client keeps their timestamps through a restart and compares the time, counter and device ID in Swift order. Reading a newer choice does not give it a fresh timestamp. Only known settings of the right type travel. Deleting a reporting choice leaves reporting off.

In a Linux trial with two scratch servers, both received the same analytics and crash reporting opt-outs, Developer commands switch and archive retention time. The open settings window followed changes on the other server. When one machine chose Never and the disconnected one then chose “After 30 days”, the latter won after reconnect, including in the local database.

## Checking two machines

On Linux, two local scratch servers with separate databases supplied the machines through `--also-server`. The client could open a chat on one, change a title on the disconnected one, find the new title by typing in the sidebar and reopen both after quitting. While the second machine was away it gained 300 workspaces. Try Again interrupted the wait, the rename reached only the second machine and the sidebar could jump from the newest topic to the renamed workspace while details loaded. Discovery through an account is covered in [machines](machines.md).

The sidebar offers Try Again even when only one machine is offline. This keeps the person on the current page and leaves live connections alone.

## Open, reconcile, recover

The client keeps pending workspace edits, pane closes, pins and sections under a separate key in client.sqlite. It opens the saved layout without closed tabs even before the first connection. It dates preferences when edited so reconnecting does not give an old pin a new timestamp. A rejected edit restores the last server value and offers a retry in the sidebar.

On Linux, two clients used the same scratch server. After a disconnect, rename, reorder, pin and archive survived quitting and reopening offline. Repeating a close from the other client during the outage left the tab closed. Deleting a workspace while a rename was in flight produced a real refusal and restored its previous name until the deletion arrived.

- Open `client.sqlite` under the release app’s Application Support directory (Codevisor). Development uses an instance-specific Client directory. Keep this distinct from server data. Account for renamed directories, legacy files and defaults, pre-schema backup, migration ledger and retired direct pairings. Import once. Preserve client preferences, local layout, pending actions and transcript caches independently of server history. A fresh profile starts empty. A failed migration must leave a recovery path.
- Show launch data before waiting on networks. Per machine, distinguish cached, catching up, current and stale with reason. Project server workspaces, chats, checkouts, project copies and pane order through pending changes and this device’s layouts. An omitted or late snapshot must not wipe unrelated machines. Keep drafts and local panes when matching shared IDs appear.
- Render edits optimistically across sidebar, detail, search and inspector. Coalesce by intent and object, including separate title, archive, order and read markers. Keep creation expectations until the object arrives. Closing and removing must survive a stale snapshot. Preserve sequence through which a session was read.
- On interrupted streams reconnect and recover a snapshot when incremental state is insufficient. Discard superseded refreshes. An accepted mutation can still await projection. Missing removals count as done. Retry transport loss, cancellation, 408 and 429 without consuming an attempt. Other 4xx restore server state. Report a refused archive. Back off by machine up to 60 seconds.
- No standalone menu or keys. Test cold offline launch, edits before connection, simultaneous changes on two clients, outage mid-rename, large lists and selection while catching up. Archived content stays read-only.

## Durable data and wire

`client.sqlite` holds preferences, launch data, machine cache, `device-layout-v1` and `navigation-outbox-v1`. Keep unsent changes on quit. Restore selection separately. Preserve server ownership of shared names and membership. Preferences sync selectively, device geometry stays local.

GET `/v1/navigation`, `/v1/events/cursor` and stream `/v1/events/socket` with cursor. `navigation.changed` refreshes projection. `sync.changed` invalidates named settings. PUT `/v1/sync/{namespace}`, GET/PUT `/v1/sync/blobs/{id}`. Mutations use owning project, session and workspace routes. Chat content uses its own session stream.

**Reconsider** A rejected edit can simply revert after refresh. Explain lost changes where the user made them.

## Parity check

Race an older snapshot against local rename and delete. Withdraw pending creations safely. First preference merge can union unsynchronized local lists with remote entries. Preserve newer remote values and deletions.

Related Swift tests include [NavigationOutbox](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/NavigationOutboxTests.swift), [NavigationRace](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/NavigationRaceTests.swift), [ClientPreferenceSync](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/ClientPreferenceSyncTests.swift).

## What the client keeps on disk

**What it can get again.** `apps/client/upkeep` has one rule for these folders, once after each start: first goes what nobody used for so many days, then what was used longest ago until the rest fits. What was used in the run stays, because it can be open or on its way, and so does what a draft names. A new folder of this kind goes into `SHELVES` and into this table.

| Folder                     | What is in it                                                                                                                      | Days                    | Size   |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------ |
| `attachments` in the cache | Files and pictures of chats, posts and the workspace, icons of plugins, sites and apps, pages of PDFs, first pictures of videos    | 30                      | 200 MB |
| `frames` in the cache      | Pictures that somebody took of a page, a model or a film                                                                           | 30                      | 200 MB |
| `chats` in the cache       | The newest messages of each chat and the steps that somebody opened. Those of a deleted chat go at once, or at the next connection | 30                      | 64 MB  |
| `offers` in the cache      | Files that other apps got by copying or dragging                                                                                   | 1                       | 200 MB |
| `extensions` in the cache  | The Chrome extension, to drag it into Chrome                                                                                       | 1                       | 200 MB |
| `pasted` in the profile    | What somebody pasted into a draft                                                                                                  | 7, once no draft has it | Any    |

**What has its own limit.**

- `seen.json` and the lists of bots in the cache have only what the sidebar shows, and 100 messages for each bot.
- Chromium keeps its profile and its cache within limits of its own. A browser without a fixed profile, as in trials, has a folder that goes with it. The next one removes what an aborted one left.
- Crash records: the last two.
- The folder of the updates has one plan and one record. The updater keeps one version to go back to.

**What belongs to the person** is never removed by itself: `client.sqlite` with drafts, messages that aren't sent and layouts, and the sounds that somebody added. Delete App Data removes it all.

## Swift references

- `packages/swift/CodevisorCore/Sources/CodevisorCore/Persistence` — [ClientStorageBootstrap.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Persistence/ClientStorageBootstrap.swift), [ClientDatabase.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Persistence/ClientDatabase.swift), [ClientDatabaseMigrations.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Persistence/ClientDatabaseMigrations.swift), [ClientPreferences.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Persistence/ClientPreferences.swift), [LegacyClientImport.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Persistence/LegacyClientImport.swift), [ClientLaunchSnapshot.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Persistence/ClientLaunchSnapshot.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Sync` — [NavigationStore.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Sync/NavigationStore.swift), [NavigationCacheStore.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Sync/NavigationCacheStore.swift), [DeviceLayoutStore.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Sync/DeviceLayoutStore.swift), [NavigationProjector.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Sync/NavigationProjector.swift), [NavigationIntent.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Sync/NavigationIntent.swift), [NavigationOutbox.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Sync/NavigationOutbox.swift), [NavigationOutboxExecutor.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Sync/NavigationOutboxExecutor.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Server` — [MachineController+NavigationSync.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Server/MachineController+NavigationSync.swift), [MachineController+NavigationRecovery.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Server/MachineController+NavigationRecovery.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [ServerNavigationSnapshot.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/ServerNavigationSnapshot.swift), [CodevisorServerClient+Events.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Events.swift), [CodevisorServerClient+Sync.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Sync.swift)

- Additional sources — [CodevisorAppVariant.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorAppVariant.swift), [ClientPreferenceSync.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/ClientPreferenceSync.swift)

[All areas](README.md)
