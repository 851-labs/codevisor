# From Swift to Blood in one update

The last Swift version of Codevisor updates itself to a version written in Blood, client and server. People keep everything and can go back.

Read from the code at `83c8d7fcc` and Sparkle 2.9.3. Lines marked **to prove** have not been tried yet. The rehearsal answers them.

## The design in short

1. **Sparkle does the crossing.** To the last Swift version, the Blood version is an ordinary update: same feed, same signature, same app name and identity.
2. **The last Swift version keeps a way back.** Before Sparkle swaps the app, it clones itself and its databases and starts a small guard program.
3. **The guard watches the first launch.** If the Blood app doesn't report that it works, the guard puts the old app back and opens it.
4. **The first Blood version changes no stored format.** It reads and writes the same databases, files, preferences and Keychain items. That makes the way back safe without losing new work.
5. **After the crossing, Blood updates itself** with its own updater on Mac, Linux and Windows. It uses the same guard.

Step 2 adds code to today's app. It ships switched off, and stays off until the owner of the app says so.

## Identity the Blood app must keep

| What                 | Value                                                                                                                                   | Why                                                                              |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Bundle and program   | `Codevisor.app`, `Contents/MacOS/Codevisor`                                                                                             | Sparkle, the Dock, Homebrew and scripts find it by name                          |
| Bundle id            | `com.851labs.HerdMan`                                                                                                                   | Permissions, preferences, notifications, login item and browser data hang on it  |
| Team and certificate | `C4M7D4G7LG`, Developer ID Application                                                                                                  | Part of the requirement below                                                    |
| Requirement          | The one `codesign` derives from the id, Developer ID and the team. Don't write a custom one                                             | macOS stores it with each permission and Keychain item                           |
| Entitlements         | Only `com.apple.security.device.audio-input`, hardened runtime on                                                                       | No Keychain group, app group or sandbox exists today. Adding one changes storage |
| Launch agent         | `Contents/Library/LaunchAgents/com.851labs.Codevisor.ServerAgent.plist`, same label, starts `Contents/Resources/codevisor-server-agent` | Starts the server after login                                                    |
| Server folder        | `Contents/Resources/server/darwin-arm64/bin` with `codevisor`, `codevisor-server`, `codevisor-terminal-proxy`                           | Links in `~/.local/bin` point there                                              |
| Info.plist           | `codevisor` URL scheme, all usage texts, minimum macOS 26.0, `SUPublicEDKey` unchanged, higher `CFBundleVersion`                        | Sparkle refuses an app without its key or with a lower build number              |
| Browser engine       | The same Chromium build and helper names as the last Swift version                                                                      | An older Chromium may not open a newer profile, so going back would break it     |
| Program id           | `LC_UUID` present in the main program. Blood 0.0.26 writes one (checked)                                                                | Local network permission uses it                                                 |

Today's Blood client uses other ids (`com.851labs.Codevisor.Blood`). It stays a separate app and can't take part in the switch.

## The crossing, step by step

1. Sparkle finds the Blood version in the appcast. `sparkle:minimumUpdateVersion` is the build of the last Swift version, so older apps update to that one first.
2. It downloads and checks the Ed25519 signature and Apple's signature.
3. The app pauses running chats and stops the server, as in every update today. _New:_ it clones what the way back needs and starts the guard.
4. Sparkle swaps the app and opens the new one. It then deletes the old app, which is why the clone is needed.
5. The Blood app does its first launch (below) and reports `healthy`.
6. The guard writes `healthy` and ends.

If a step before 4 fails, the old app was never touched. It starts its server again and keeps working.

The guard is one Blood program, `codevisor-update`, signed by the same team. It keeps one record with one state:

```
prepared ─▶ installed ─▶ starting ─▶ healthy
    │                        │
    ▼                        ▼
not_installed            restoring ─▶ restored | restore_failed
```

- `not_installed`: the old app is still there. The guard opens it.
- `starting` turns into `restoring` when the app ends twice without a report, reports `failed`, or shows no progress for 60 seconds.
- Quitting by hand isn't a failure. The app reports `closed`, and the next launch continues in `starting`.

Only the guard writes this record. The app writes its own report, `first-launch.json`. No file has two writers.

## What is stored, and who takes it over

"Same place" means the Blood version reads and writes it as it is. Nothing is copied or converted.

| Data                                                                                                   | Where                                                                                      | Who and when                                                                                              |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Chats, workspaces, projects, bots, automations                                                         | `~/.codevisor/data/codevisor-server.sqlite`                                                | Blood server, same place. Both servers are at migration 123. The first Blood version adds none            |
| Attachments, bot homes, agent sign-ins and profiles, MCP secrets, skills, plugin data, saved terminals | `~/.codevisor/data/*`                                                                      | Blood server, same place                                                                                  |
| Plugins, repositories, logs                                                                            | `~/.codevisor/{plugins,repos,logs}`                                                        | Blood server, same place                                                                                  |
| Running agents                                                                                         | Paused-turn and restart files in the data folder                                           | Swift app pauses them before the swap. Blood server continues them at start, as after today's updates     |
| Tabs, splits, selected tabs, workspace drafts                                                          | `~/Library/Application Support/Codevisor/client.sqlite`, `device-layout-v1`                | Blood client, same place, first launch                                                                    |
| Message drafts and their files                                                                         | `client.sqlite`, `composer-*`; folders `ClientAssets`, `ComposerAttachments`, `FileDrafts` | Blood client, same place, first launch                                                                    |
| Settings, sidebar state, favorites, feature flags                                                      | `client.sqlite`, `client_values` and `client_preferences`                                  | Blood client, same place, first launch                                                                    |
| Machines, changes not sent yet, sync copies                                                            | `client.sqlite`, `machines`, `navigation-outbox-v1`, `configSync.*`                        | Blood client, same place. Unsent changes must go out, not be dropped                                      |
| Codevisor sign-in, this device's key, machine tokens                                                   | Login Keychain, `com.851labs.Codevisor.cloud-session` and `….machine-token`                | The Blood app's **main program** reads them. A helper with another id would make macOS ask for a password |
| Menu bar mode, standalone server, sandbox mode, account list, window position                          | Preferences `com.851labs.HerdMan`                                                          | Blood client through `NSUserDefaults`, first launch                                                       |
| Browser sign-ins and history                                                                           | `~/Library/Application Support/com.851labs.HerdMan/Chromium-v2`, key in the Keychain       | Blood client, same place, first browser tab                                                               |
| Data of plugin panes                                                                                   | `~/Library/WebKit/com.851labs.HerdMan`                                                     | WebKit, by bundle id                                                                                      |
| Custom sounds                                                                                          | `~/Library/Application Support/Codevisor/sounds`                                           | Blood client, same place                                                                                  |
| Alpha or Stable                                                                                        | `~/.codevisor/data/app-update-channel`                                                     | Blood updater, before its first check                                                                     |
| Login item, server agent                                                                               | macOS, by bundle id                                                                        | Login item stays. The Blood app registers the agent again at launch, as today's app does                  |
| Accessibility, Screen Recording, Full Disk Access, microphone, notifications, local network            | macOS, by bundle id and requirement                                                        | Nobody. They stay valid if the identity table holds. **To prove**                                         |
| Keyboard shortcuts                                                                                     | Not stored. The app has a fixed list                                                       | Blood client has the same list                                                                            |
| Caches                                                                                                 | `~/Library/Caches/Codevisor`                                                               | Rebuilt                                                                                                   |

Values in `client.sqlite` are Swift `JSONEncoder` output. Dates are seconds since 2001 unless the type says otherwise. Keep unknown fields and unknown keys when writing, or going back loses them.

## First launch of the Blood version

For everyone building the client. In this order:

1. **Take the lock** `Runtime/app-instance-<hash>.lock` as `AppInstanceLease.swift` does. The hand-over releases it when the installed build number is the new one. If another copy runs, show it and quit.
2. **Report `starting`** in `first-launch.json` with the build number. Report again at each step below.
3. **Check the data's age.** The last Swift version leaves a mark in `client.sqlite`. If the file exists without the mark, the person skipped that version (Homebrew, disk image). Install the last Swift version, which upgrades the data and crosses over by itself. Never guess at older formats.
4. **Open `client.sqlite`.** Don't change its tables. If it can't be read, report `failed` and touch nothing.
5. **Read preferences and the Keychain** in the main program, without showing a prompt. A refused item means "sign in again" for that item only. Never delete it.
6. **Start as before**: menu bar mode without a window if it was on, otherwise the main window at its old place with its tabs, selection and drafts.
7. **Register the server agent**, start the server and wait until it answers with this build's version. Report progress while it upgrades data.
8. **Let paused chats continue.** The server does this. The client only shows it.
9. **Report `healthy`** when the database is open, the server answers and the window or menu bar icon is there. Nothing optional, such as network or sign-in, may delay it.
10. **Then clean up**: remove `app-update-status.json`. Keep the way back.

It must not ask for permissions that were already given, show the welcome screens, or delete a file it doesn't know.

While the way back is open: no server migrations, no new formats, no removed files.

## The way back

**What is kept**, in `~/Library/Application Support/Codevisor/Previous`:

- the old app as an APFS clone, in a folder without `.app` so macOS doesn't see a second Codevisor
- clones of both databases, taken while the server is stopped
- the preferences and the small settings and secret files of the server

A clone takes no space at first. After the swap the old app takes about 1 GB, and the databases as much as has changed since.

**How it goes back.** The guard stops the new app and its server, swaps the old app back in one step and opens it. This happens by itself after a failed first launch. Later, Settings has "Go back to the previous version".

**Which data the old app gets.** The current data, with all new chats. The database clones are only used if the current file is damaged.

**No loop.** The old app remembers the build it came back from and doesn't install it again.

**When it ends.** After 14 days, or earlier when the disk is nearly full. From then on Blood may change formats.

**For everyone at once.** Taking the Blood version out of the appcast and the server feeds stops further crossings. Installing the last Swift disk image by hand also works, because the identity and the formats are the same.

## Servers without the app, other machines, sandboxes

| Where               | How it crosses                                                                                                                                                                            | Way back                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Linux servers       | The TypeScript updater installs the Blood archive from `server/{stable,alpha}.json`. The archive already has the files it asks for (`main.js`, `bin/node`)                                | The last TypeScript version keeps `.previous` and starts the guard |
| Macs, server only   | The same, on Apple silicon                                                                                                                                                                | The same                                                           |
| Intel Macs, Windows | **They can't cross yet.** Windows x64 builds and passes a local update rehearsal, but the rollback guard and service parity are pending. Our Blood toolchain list has no Intel Mac. They keep getting the TypeScript server under the same version number | Not needed                                                         |
| Cloud sandboxes     | The cloud picks the runner archive. The runner protocol stays at 1                                                                                                                        | The cloud goes back to the older archive                           |
| Mac sandboxes       | New ones get an image with the new app. Existing ones update like any Mac                                                                                                                 | As on a Mac                                                        |
| iPhone app          | No change. It talks to either server                                                                                                                                                      | Not needed                                                         |

Machines cross at different times, so both clients must work with both servers.

## The Blood updater

One package, used by the app and the server, for all versions after the crossing.

- **Check** one feed file for all programs and systems. The file itself is signed with today's Ed25519 key and names version, build, channel, system, size and SHA-256. Today's server feed only has a checksum from the same address, so whoever controls that address controls the servers.
- **Download** with resume, to the same disk as the install.
- **Verify** size, SHA-256, the feed's signature, a higher build number, the exact file list. On the Mac also `codesign` against our requirement and Gatekeeper.
- **Swap** in one step. Mac: exchange the two app folders. Linux: rename folders. Windows can't replace a running program, so each version gets its own folder and a pointer moves.
- **Restart** and watch with the guard. Go back if it doesn't become healthy.

It has one state at a time: `idle`, `checking`, `downloading`, `verifying`, `ready`, `waiting_to_restart`, `swapping`, `starting`, `healthy`, `restoring`, `restored`, `failed` with a reason.

From miso we take the tools behind an interface with fakes for tests, the check of the app against a requirement, the second check right before the swap and the refusal to update from a read-only place. We add the signed feed, channels, the kept version, the health check, and Linux and Windows.

The app also keeps answering `app-update-request.json` in the data folder. Phones and other Macs start its update that way.

Today's appcast and server feeds stay as long as anyone runs a Swift or TypeScript version.

## Risks

| Risk                                                                                                                                                   | Answer                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Folder access for agents may be stored under the server's program (`node`), not the app. The Blood server is another program, so macOS would ask again | **To prove** first. If true, start the server so that the app is responsible for it, already in the last Swift version |
| The Keychain asks for a password                                                                                                                       | Same id and team, main program only. **To prove** with items made by the published app                                 |
| Blood misreads a stored value and writes back less                                                                                                     | Tests with files from the last Swift version. Unknown fields are kept. Clones exist                                    |
| Blood app starts but is unusable, and reports `healthy`                                                                                                | "Go back" in Settings, and Alpha first                                                                                 |
| The app folder belongs to an administrator                                                                                                             | Sparkle asks for the password today. The guard needs the same, or says before the update that there is no way back     |
| Homebrew, disk image and `install.sh` skip the last Swift version and its guard                                                                        | Step 3 of the first launch                                                                                             |
| A database of many GB makes the crossing slow                                                                                                          | Clones, never byte copies. On a disk without clones, only copy if there is room, otherwise don't cross                 |
| The new app and an old server, or the reverse, share one data folder                                                                                   | The database lease both servers use. The guard waits until it is free                                                  |

## Before the switch

- [ ] The Blood client covers [every area](features/README.md), and passes the first-launch list with realistic data
- [ ] The Blood server passes the conformance suite with no open entry under "Missing" that a Mac user would notice
- [ ] The rehearsal passes, including a forced failure at each step and a way back
- [ ] The Blood app is notarized and stapled, and Gatekeeper accepts it on a Mac that never saw Codevisor
- [ ] The last Swift version is out on Stable with the guard switched on, and stays in the feed for good
- [ ] Alpha has crossed first, without lost data or restores we can't explain
- [ ] Someone decided what happens to Windows and Intel Mac servers

## The rehearsal

In a macOS virtual machine, never on a Mac in use:

1. Install the published app. Create chats, drafts, tabs, settings and a sign-in to a local test cloud. Grant permissions. Turn on menu bar mode and the login item.
2. Write down checksums of files, database rows, Keychain access, permission rows, login item and agent.
3. Serve a test appcast inside the VM. The stand-in is a small Blood app with the identity above, signed with our certificate and its own test update key. Sparkle accepts a new key when Apple's signature matches.
4. Let the published app update itself. Compare everything from step 2, and use each permission and Keychain item from the stand-in.
5. Repeat with a guard, and break it on purpose: crash at launch, hang, damaged download, wrong team, lower build, full disk, lost power during the swap.

The stand-in isn't notarized until that is approved. Until then the rehearsal can't prove Gatekeeper.

## Order of work

1. Stand-in app, bundle packaging and signing, first crossing in the VM. It answers the **to prove** lines and can still change this plan.
2. The guard, with every failure above.
3. The Blood updater: Mac, then Linux, then Windows.
4. The switched-off hook in the last Swift and TypeScript versions.
