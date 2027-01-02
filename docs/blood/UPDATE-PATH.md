# From Swift to Blood in one update

The last Swift version of Codevisor updates itself to a version written in Blood, client and server. People keep everything and can go back.

Read from the code and from Sparkle 2.9.3, and tried in a virtual Mac: the published app updates itself to the last Swift version, and that one to the Blood client and server. [Results](#what-the-rehearsal-showed) are below. **Not proven** marks what could not be tried yet.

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
| Program id           | `LC_UUID` present in the main program, and the same one in `codevisor-server`. `bundle.mjs` copies it and `check.mjs` looks at it       | The permission for the local network goes by it. See the risks                   |

Today's Blood client uses other ids (`com.851labs.Codevisor.Blood`). It stays a separate app and can't take part in the switch.

## The crossing, step by step

1. Sparkle finds the Blood version in the appcast. `sparkle:minimumUpdateVersion` is the build of the last Swift version, so older apps update to that one first.
2. It downloads and checks the Ed25519 signature and Apple's signature. _New:_ meanwhile the app has its guard clone the version that runs (`keep-early`), and lets macOS look at the clone.
3. The app pauses running chats and stops the server, as in every update today. _New:_ it clones the databases and starts the guard.
4. Sparkle swaps the app and opens the new one. It then deletes the old app, which is why the clone is needed. _New:_ neither app has a window in between, so the guard shows the last page of the update in the same place (`page`), until the new app has a window.
5. The Blood app does its first launch (below) and reports `healthy`.
6. The guard writes `healthy` and ends.

The appcast item of the Blood version carries `<codevisor:guarded>true</codevisor:guarded>`. Only that mark switches step 3 on, so the hook sleeps in every other update. `update-appcast.mjs --crosses-from <build>` writes the mark and the minimum, and keeps the last Swift version in the feed for good. Without it that version would leave the feed after 40 releases, and older apps could never cross.

If a step before 4 fails, the old app was never touched. It starts its server again and keeps working.

The guard is one Blood program, `codevisor-update` (`apps/updater-blood`), signed by the same team. It keeps one record with one state:

```
prepared ─────────▶ keeping_data ──────────────▶ starting ─▶ healthy
waiting_for_exit ─▶ keeping_data ─▶ swapping ─▶ installed ─▶ starting
        │                │             │            ▲           │
        └──▶ not_installed ◀───────────┘            └───────────┤ second start
                                                                ▼
     healthy ─ the person goes back ─▶ restoring ─▶ reopening ─▶ restored | restore_failed
```

- `prepared` is for Sparkle, which swaps the app itself. `waiting_for_exit` and `swapping` are for our own updater.
- `keeping_data` copies the databases once more, after the old version has ended and before the new one opens them. See below.
- `not_installed`: the old app is still there. The guard opens it.
- `awaiting_rights`: the old app can come back, but only an administrator may replace the app, and nobody has allowed it yet. What is in place runs until then, and the next start asks again. See [below](#where-only-an-administrator-may-replace-the-app).
- `starting` turns into `restoring` when the app ends twice, reports `failed` or `damaged_data`, or stands still. Time alone is never a reason, because people have slow disks and large folders. The server counts what really moves, which are the steps of its database and its own bytes on the disk, and the app passes that on. As long as the number grows, the guard waits. One that stands still gets 60 seconds, and 10 minutes while it works on its data, where a single write can take long and nobody sees it move. One that never said anything in that time gets a second start too. The guard counts its own waiting, so sleep doesn't count.
- Quitting by hand isn't a failure. The app reports `closed`, and the next launch continues in `starting`.
- After the change the guard stays 10 seconds with an old server that it started, and starts it again if it ends, at most four times. Nobody else would. This is no part of the change: the record is final and the guard's lock is free before it begins.
- **The version changes last.** Databases go back first, then the app, in one step. If the power goes in between, the new version still starts and brings the guard back. The old one couldn't.

**The last copy of the data.** The first copy is made while the old version still runs, and it can write for minutes after that. So `keeping_data` makes a second one under another name. The record then names it in the same step that ends the state, and only after that the first one goes. If the second one fails, for example because the disk is full, the first one counts and `copies` in the record says why. Once the new version can have opened the data, it is never copied again, also after a power cut.

**On the Mac the new version waits for it.** Sparkle opens the new app itself, so the guard has no moment of its own. The first start therefore says `waiting`, and opens no database until the record has left `prepared` and `keeping_data`. It could have made the copy itself instead. We chose waiting because two programs open databases there, the app and its server, and macOS can start the server first. One program that copies and two that only look at the record can't get in each other's way, and the rules for a full disk and a power cut stay in one place. It waits for as long as a guard holds its lock, because a disk that can't clone needs minutes. Without a guard the start goes on after 30 seconds, and the guard sees in the report that it is too late for a copy.

Only the guard writes this record. The app writes its own report, `first-launch.json`. No file has two writers.

## What is stored, and who takes it over

"Same place" means the Blood version reads and writes it as it is. Nothing is copied or converted.

| Data                                                                                                   | Where                                                                                                                        | Who and when                                                                                              |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Chats, workspaces, projects, bots, automations                                                         | `~/.codevisor/data/codevisor-server.sqlite`                                                                                  | Blood server, same place. Both servers are at migration 123. The first Blood version adds none            |
| Attachments, bot homes, agent sign-ins and profiles, MCP secrets, skills, plugin data, saved terminals | `~/.codevisor/data/*`                                                                                                        | Blood server, same place                                                                                  |
| Plugins, repositories, logs                                                                            | `~/.codevisor/{plugins,repos,logs}`                                                                                          | Blood server, same place                                                                                  |
| Running agents                                                                                         | Paused-turn and restart files in the data folder                                                                             | Swift app pauses them before the swap. Blood server continues them at start, as after today's updates     |
| Tabs, splits, selected tabs, workspace drafts                                                          | `~/Library/Application Support/Codevisor/client.sqlite`, `device-layout-v1`                                                  | Blood client, same place, first launch                                                                    |
| Message drafts and their files                                                                         | `client.sqlite`, `composer-*`; folders `ClientAssets`, `ComposerAttachments`, `FileDrafts`                                   | Blood client, same place, first launch                                                                    |
| Settings, sidebar state, favorites, feature flags                                                      | `client.sqlite`, `client_values` and `client_preferences`                                                                    | Blood client, same place, first launch                                                                    |
| Machines, changes not sent yet, sync copies                                                            | `client.sqlite`, `machines`, `navigation-outbox-v1`, `configSync.*`                                                          | Blood client, same place. Unsent changes must go out, not be dropped                                      |
| Codevisor sign-in, this device's key, machine tokens                                                   | Login Keychain, `com.851labs.Codevisor.cloud-session` and `….machine-token`                                                  | The Blood app's **main program** reads them. A helper with another id would make macOS ask for a password |
| Menu bar mode, standalone server, sandbox mode, account list, window position                          | Preferences `com.851labs.HerdMan`                                                                                            | Blood client through `NSUserDefaults`, first launch                                                       |
| Browser sign-ins and history                                                                           | `~/Library/Application Support/com.851labs.HerdMan/Chromium-v2`, key in the Keychain                                         | Blood client, same place, first browser tab                                                               |
| Data of plugin panes                                                                                   | `~/Library/WebKit/com.851labs.HerdMan/WebsiteDataStore`                                                                      | WebKit, by bundle id                                                                                      |
| Custom sounds                                                                                          | `~/Library/Application Support/Codevisor/sounds`                                                                             | Blood client, same place                                                                                  |
| Alpha or Stable                                                                                        | `client.sqlite`, field `alphaUpdatesEnabled` of `settings`. The file `~/.codevisor/data/app-update-channel` tells the server | Blood client, same place, first launch. The app writes the file at every start                            |
| Login item, server agent                                                                               | macOS, by bundle id                                                                                                          | Login item stays. The Blood app registers the agent again at launch, as today's app does                  |
| Accessibility, Screen Recording, Full Disk Access, folders, microphone, notifications, local network   | macOS, by bundle id and requirement                                                                                          | Nobody. They stay valid because the identity stays. Tried                                                 |
| Keyboard shortcuts                                                                                     | Not stored. The app has a fixed list                                                                                         | Blood client has the same list                                                                            |
| Caches                                                                                                 | `~/Library/Caches/Codevisor`                                                                                                 | Rebuilt                                                                                                   |

Values in `client.sqlite` are Swift `JSONEncoder` output. Dates are seconds since 2001 unless the type says otherwise. Keep unknown fields and unknown keys when writing, or going back loses them.

## First launch of the Blood version

For everyone building the client. `apps/client/installed` does steps 1, 2, 4, 7, 9 and 10 today, and its tests show how. [What is missing](#what-the-client-doesnt-do-yet) is below. In this order:

1. **Take the lock** `Runtime/app-instance-<hash>.lock` as `AppInstanceLease.swift` does. The hand-over releases it when the installed build number is the new one. If another copy runs, show it and quit.
2. **Report `waiting`** in `~/.codevisor/update/first-launch.json` with the build number and the process, before anything else. Then, if `update.json` isn't in a final state, start `~/.codevisor/update/codevisor-update resume <record>`. After a power cut nobody else brings the guard back. **Open no database** while the state is `prepared` or `keeping_data` and a guard holds `update.json.lock`, or for 30 seconds without one. Then report `starting`, and again at each step below with a higher `step`. The server starts the guard and waits in the same way.
   Until `healthy`, catch a crash yourself: write its stack to `crash.txt` beside the report and end at once. Otherwise macOS puts "quit unexpectedly" in front of the old app, which is back by then. Error reports may put their own handler in place only after that, and can send `crash.txt` later.
3. **Check the data's age.** Every Swift version that has the guard in it writes its build number into `client_metadata` in `client.sqlite`, as `update_guard.opened_by_build`. If the file exists without it, the person skipped that version (Homebrew, disk image). Install the last Swift version, which upgrades the data and crosses over by itself. Never guess at older formats. [How](#when-somebody-skipped-the-last-swift-version) is below. The Blood app leaves the same mark in a file that it makes itself.
4. **Open `client.sqlite`.** Don't change its tables. Read all of it once with `quick_check` and say `checking` meanwhile. If it is damaged and the kept copy isn't, report `damaged_data`. If it can't be read for another reason, report `failed`. Touch nothing in both cases.
5. **Read preferences and the Keychain** in the main program, without showing a prompt. A refused item means "sign in again" for that item only. Never delete it.
6. **Start as before**: menu bar mode without a window if it was on, otherwise the main window at its old place with its tabs, selection and drafts.
7. **Register the server agent**, start the server and wait until it says `ready` with this version's `build`. A server of the old version can still be running out of a folder that is gone, so replace it. The guard only hears the app, so pass on what the server writes to `server-startup.json`: everything with a new `step` as `starting`, or as `checking` in the stage `openingDatabase`, and a failure with the code `SQLITE_CORRUPT` or `SQLITE_NOTADB` as `damaged_data`. After a failure, end without "Quit Codevisor?" when the guard asks: it waits 10 seconds for an answer.
8. **Let paused chats continue.** The server does this. The client only shows it.
9. **Report `healthy`** when the database is open, the server answers and the window or menu bar icon is there. Nothing optional, such as network or sign-in, may delay it.
10. **Then clean up**: remove `app-update-status.json`. Keep the way back. The server looks every hour whether its time is over.

It must not ask for permissions that were already given, show the welcome screens, or delete a file it doesn't know.

While the way back is open: no server migrations, no new formats, no removed files.

**The notice “App Background Activity”** doesn't come from the update. macOS shows it once, when an app registers its server agent for the first time, and keeps “notified” with the identity of the app. The Blood version has the same identity and the same agent, so macOS finds the old entry. The notice in the first pictures of the rehearsal was from the Swift app, and stood there because nobody had closed it. Once it was closed, it came back neither with the Swift app nor after the update.

### When somebody skipped the last Swift version

Homebrew, a disk image and `install.sh` can put the Blood app in the place of any older one. `App.between` in `apps/client/installed` notices it by the missing mark, before anything opens the data. A small window shows each step, with the page of an update. Then, without a click:

1. The updater fetches the last Swift version. Its feed file is `blood/last-swift.json`, signed like the others. `publish-update-artifacts.sh` writes it together with the first Blood feed for the Mac, for the build that `BLOOD_CROSSES_FROM` names.
2. `codevisor-update hand-over` waits until the app has ended, leaves `app-update-request.json` in the data folder, exchanges the two apps and opens the Swift one. There is no guard and no way back: the data wasn't touched, and the Swift version is the older one.
3. The Swift version brings the data up to date at its first start, finds the request and updates itself, with its guard as for everybody else.

If the download fails, the window says why and offers to try again. A power cut leaves one of the two apps in place, and each goes on from there.

### What the client doesn't do yet

Settings, sign-in, this device's key, machines, tabs, splits, the open chat, drafts and the pages of plugins come across, and are there again after going back. What is left:

- **Apps that a tool shows inside a chat** don't show there yet, and can't be moved beside it. In a tab they open. See [plugin panes](features/plugin-panes.md).
- **What the page of a self-made plugin remembered** in the browser storage starts empty. It is still there after going back. No plugin of ours has a page.

### What is taken over more than once

The Blood app keeps drafts, the arrangement of tabs and changes that a machine hasn't heard yet in a form of its own, and the Swift app's stays where it is. Somebody can use the Swift app again in between, because an update went wrong or because they went back. So the Blood app writes down what it took over, in the words of the Swift app. If that says something else at a later start, what the Swift app changed since counts, because it was the last.

- **Drafts**: a new or changed one replaces the one here. One that is gone there goes here too, unless somebody wrote on here.
- **Arrangement of tabs**: the Swift app's counts again for every workspace that it has arranged.
- **Changes that no machine has heard**, such as a new name given while the other Mac was asleep: `navigation-outbox-v1`. They are sent from here, and going back returns what is left of them. The Swift app knows a few more that the Blood app can't send, such as a deleted project. Those stay in the list, and the Swift app sends them after going back.

### Browser profiles

The browser is the same in both apps: the same Chromium, the same helpers, one folder for each machine in `~/Library/Application Support/com.851labs.HerdMan/Chromium-v2`, named by the SHA-256 of its id. Nothing is copied or converted. So going back needs nothing either.

- **Chromium must find its key.** The cookies are encrypted with a key in the Keychain. The entry is `com.851labs.HerdMan.browser.safe-storage`, but Chromium asks for “Chromium Safe Storage”. `CodevisorBrowserStorage.dylib` turns the question around, and macOS lets a library do that only if it is loaded when the program starts. The Swift app is linked against it. `release-app.mjs` adds it to the Blood client, and `check.mjs` refuses an app without it.
- **Without that library everything is lost.** Chromium makes a key of its own, can't read the cookies and deletes them from the folder. Going back doesn't bring them back.
- **The folder and the key belong together.** Only a release that is signed by us opens the real folder, and then with the real key. Every other build makes a folder of its own for each start, with a made-up Keychain.
- **Chromium doesn't get newer while the way back is open**, because an older one may refuse the profile of a newer one. That also holds from one Blood version to the next. An update that brings a newer Chromium needs a copy of the profiles first. The guard doesn't make one yet.

Tried with the release app and a made-up site, which set one cookie with an end and one for the session: both were there in Blood without a question from macOS. Blood added two, and the Swift app then had all four. The profile of a second machine kept its cookies. The same build without our signature opened none of the 611 files. Not tried: a second machine that is online, and a Mac that also has the real Chromium.

## The way back

**What is kept**, in `~/.codevisor/update`:

- the old app as an APFS clone, in a folder without `.app` so macOS doesn't see a second Codevisor
- copies of both databases with their journals, taken after the old version has ended

A clone takes no space at first. After the swap the old app takes about 1 GB, and the databases as much as has changed since.

**How it goes back.** The guard stops the new app and its server, swaps the old app back in one step and opens it. This happens by itself after a failed first launch. Later the person can do it in Settings, on the page Updates, which names the version and the last day for it. The app then pauses the chats, calls `codevisor-update go-back`, and ends.

**The old app is cloned while the new one is downloaded.** The Swift app has 38,000 files, and cloning them takes 4 seconds on a fast Mac. Nobody should wait for that with all chats paused. If the early clone is missing or belongs to another build, `prepare` makes one.

**macOS looks at the old app before.** It checks an app at the first start of each copy, and shows “Verifying “Codevisor”…” for that long: about 16 seconds for the large Swift app. So the guard lets it do that in advance, with `gktool scan`: with the early clone, and once more when an update has gone well. macOS keeps the result for these files, also when their folder moves. A downloaded version gets the same before anybody installs it.

**Which data the old app gets.** The current data, with all new chats. Messages that weren't sent are in a place of their own in the Blood app, so it puts them where the Swift app looks before it ends. The database clones are only used if the current file is damaged.

**Damage is looked for once.** A damaged first page or a file that is cut off shows at once, but damage in the middle only when somebody reads there, which can be weeks later, when the old data is gone. So the first start after an update reads every table, for about a second per 3 GB. If the kept copy has damage too, it is older than the update. Going back wouldn't help then, so the start goes on.

**What people see.** The old app says once that the update didn't work and that their version is back.

**No loop.** The old app reads the guard's record and refuses the build that came back, with a message. A higher build is offered as usual.

### Where only an administrator may replace the app

Somebody who isn't an administrator, or whose app belongs to root, can't exchange anything in /Applications. The guard stays a program of the person. Only the exchange gets more rights, in a mode of `codevisor-update` that runs as root:

- **It is asked for once, before any chat pauses.** macOS puts the name of the program that asks on top of its question, so the app asks by itself when `rights <plan>` says so. It also makes the command by itself, because the updater inside the app is a file that the person's programs could have changed. Cancelling leaves everything as it was. Without the right `prepare` refuses with 77. For going back later, `rights` and `go-back` do the same with the record.
- **Root starts only a copy that it has checked.** The app can belong to the person, or to an administrator whose programs could change it. So the command copies the updater from the app into a folder that only root can write, has macOS check that we signed the copy, and starts that one.
- **It knows one place and two versions** from its first moment on, and only the user who started it may speak to it. Root can answer the guard, and nobody else.
- **It believes neither folder.** It copies the version into that folder of root, takes away every right that came along, gives it the owner of the app in place, and installs it only if it is a whole app with our signature and the build from the question. Nothing but the app itself may say its build. It touches nothing but an app directly in /Applications, because the plan that names the place is a file that the person's programs can write, and it leaves another app alone that somebody put there meanwhile.
- **The old app stays with root until the guard is done.** So going back is one exchange, also when the guard's own copy is damaged.
- **One limit is known and accepted.** Going back has to work after a restart too, so the answer to one question also allows the version before. With it a program of the person could have an older Codevisor put back. It can only be one that we signed, and the next update replaces it.
- **Root starts every updater that we ever signed,** also an old one. If a version of it should have a hole, a repair alone doesn't help where the app belongs to the person: a program could put the old one back. Then the repaired one needs a new identifier, and the command has to ask for that one.
- **It ends with the guard.** So going back after a failed first start needs no second question. It waits two hours for the first guard, because other updates can come before, and one minute for the next one. Only after a restart of the computer in the middle of the change it is gone, and then the guard asks by itself.

**The change from Swift isn't offered there.** Sparkle asks for an administrator on its own, and its root program ends with the exchange, so the guard could not go back. The last Swift version has to look before it offers the change, and say to move Codevisor to the person's own Applications folder first. That look isn't on main yet.

**When somebody ends it in the middle.** A server that opens its data ends at once when a person logs out, the computer shuts down or the guard asks for it. A change of the data is one transaction, so the data is as before or as after, and the next start goes on. The old version can read both, because a new version only adds to the data while the way back is open.

**When it ends.** After 7 days, or as soon as less than 5 GB of the disk is free. On the first day, on which most people notice what they miss, only less than 1 GB counts. The record then says `given_up` and how much room that made, and the page tells the person. From then on Blood may change formats.

**For everyone at once.** Taking the Blood version out of the appcast and the server feeds stops further crossings. Installing the last Swift disk image by hand also works, because the identity and the formats are the same.

## Servers without the app, other machines, sandboxes

| Where             | How it crosses                                                                                                                                                                                                                                                                                                             | Way back                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Linux servers     | The TypeScript updater installs the Blood archive from `server/{stable,alpha}.json`. The archive already has the files it asks for (`main.js`, `bin/node`)                                                                                                                                                                 | The archive brings the guard. See below                                                         |
| Macs, server only | The same, on Apple silicon                                                                                                                                                                                                                                                                                                 | The same                                                                                        |
| Windows servers   | The TypeScript updater unpacks the Blood archive into `server-updates/windows-<build>` and points `windows-build` at it, as in every update today. The archive needs `BUILD.json`, `runtime/node` and the launcher where they are today, and `vcruntime140.dll` beside each Blood program: a fresh Windows doesn't have it | The guard moves the pointer back. The installed version never goes, because it has the launcher |
| Intel Macs        | **They can't cross yet.** They keep getting the TypeScript server under the same version number. See below                                                                                                                                                                                                                 | Not needed                                                                                      |
| Cloud sandboxes   | The cloud picks the runner archive. The runner protocol stays at 1                                                                                                                                                                                                                                                         | The cloud goes back to the older archive                                                        |
| Mac sandboxes     | New ones get an image with the new app. Existing ones update like any Mac                                                                                                                                                                                                                                                  | As on a Mac                                                                                     |
| iPhone app        | No change. It talks to either server                                                                                                                                                                                                                                                                                       | Not needed                                                                                      |

Machines cross at different times, so both clients must work with both servers.

**Each system crosses once its Blood build exists.** The signed feed lists one package per system. A system without a package stays where it is. `publish-update-artifacts.sh` writes that feed only for the systems named in `BLOOD_SYSTEMS`, a variable of the repository that nobody has set yet. With a Linux app in it, `release-alpha.yml` builds that app too.

**The app on Windows** is new, so nobody crosses to it. Its installer lays it out so that the first update finds what the guard expects:

- `%LOCALAPPDATA%\Programs\Codevisor`, per person and without administrator rights. The guard can't write to Program Files or into an MSIX package.
- Each version in `versions\windows-<build>`, in the layout of the one on Linux: `BUILD.json` at its top, `bin` with the app and its server, and `libexec` with the runner and the guard. `vcruntime140.dll` is beside every program.
- `windows-build` beside `versions`, with the number of the version that starts. None of them stays for good, so the plan names no `installed` one. Without a usable number the newest whole version starts.
- A small `Codevisor.exe` at the top, `apps/client/installed/windows/starter.c`. Shortcuts, `codevisor://` links and start at login point to it, never to the folder of a version. An update doesn't replace it, so it only chooses the version and hands over the link. All else is in the app.
- `fetch` beside `versions`: where a download waits, as the guard moves the new version with a rename.
- Nobody on Windows runs a server for a person, so the app starts its own, hidden and with `logs\server.log`, and it goes on when the app ends. It listens only on this computer. The firewall knows a program by its path, and would ask again after each update.
- The data of the server, the record, the copies and the guard are in `%USERPROFILE%\.codevisor`, as everywhere. What the app keeps for itself is in `%LOCALAPPDATA%\Codevisor`.
- `runs` is a `desktop` that starts `bin\Codevisor.exe`, without a `server_unit`. In the feed it is `windows-x64-app`, as `Codevisor-Windows-x64.tar.gz`. `App.windows_setup` has the values of the plan.

`packages/blood/scripts/windows-client/try-app.mjs` goes through it with a trial installation, which takes a version that works and one that crashes from a signed feed that is made up.

**The app on Linux** is new too, and it goes the same way as on Windows. What a package installed belongs to the system, so an update never touches it:

- `/usr/lib/codevisor/app`: the version of the package, with `BUILD.json` at its top and the layout of a server's archive. `bin` has the app, its server, Node and ffmpeg, and `libexec` the runner and the guard. This is the `installed` of `Place.Pointer`.
- `~/.codevisor/versions/linux-<build>`: a newer version, in the same layout. `linux-build` beside `versions` has the number of the one that starts. Not in `XDG_DATA_HOME`: a terminal can have that variable while systemd doesn't, and then app and server would take different versions.
- `/usr/lib/codevisor/codevisor-app`: the starter. Like the one on Windows it takes the version of `linux-build` only if the number is higher than that of the package and `BUILD.json` in the folder agrees. A newer package wins over an older update that way. `codevisor-app --server` starts the server of the same version, and that is what systemd runs for the person. So app and server always change together.
- `~/.codevisor/fetch`: where a download waits. It has to be on the disk of `versions`, because the guard moves the new version with a rename.
- Record, report, copies and guard are in `~/.codevisor/update`, as on the Mac. Both programs are found and ended by their folder. `runs` is a `desktop`: it starts `bin/codevisor-app`, and the new app starts its server. `server_unit` is `codevisor-server.service` where systemd runs our server, and nothing where it doesn't or where the person has a server of their own. The guard stops that unit first. Otherwise systemd would start the server again in the middle of the change.
- With a unit the guard runs in a service of its own, and it takes the names of the screen along, because systemd often doesn't know them. So only the app brings the guard back after a power cut, never the server.
- In the feed: `linux-x64-app` and `linux-arm64-app`, as `Codevisor-Linux-x64.tar.gz` and `Codevisor-Linux-arm64.tar.gz`, each with one folder.

When the package is removed, `versions/linux-<build>`, `linux-build` and `fetch` go with it, for every person the computer knows. Debian and Fedora want packages to leave home folders alone, because what is in them is the person's. These are our programs, and nobody would find them. So each is deleted with the rights of its person, never with those of root, and a home on a network stays as it is, as another computer may use it.

An update through apt, dnf or pacman has no guard: no way back and no copy of the databases.

`packages/blood/scripts/linux/try-update.mjs` goes through it with the installed package, which takes a version that works and one that crashes from a signed feed that is made up. `App.linux_setup` in `apps/client/installed/setup.blood` has the values of the plan. The app reads the key of the feed from `updateKey` in its `BUILD.json`, and a package without that key doesn't update itself. A person's own server stays as it is: the guard neither copies its database nor ends it, and its chats don't pause.

**Every server takes the last TypeScript version first.** The server feed of today has one version for everybody, so a server from before it would have jumped straight to Blood with its old updater: without a guard and without a way back. Now the last TypeScript version stays at the top of the feed for good, and the Blood version is beside it in `next`, with the build that it `crossesFrom`. Older servers don't know `next` and take the one at the top. The last TypeScript server looks at `next` too. A Blood server never reads this feed, only the signed one, so a system's server belongs into `BLOOD_SYSTEMS` from the day on that it can cross. `publish-update-artifacts.sh` writes it when `BLOOD_CROSSES_FROM` names that build, and nothing sets it yet. What reads the top of the feed for a fresh install, such as `install.sh`, `install.ps1` and the cloud, gets the last TypeScript version and crosses from there.

**The way back of a server.** The Blood archive has the guard in `libexec/codevisor-update`. The last TypeScript server looks for it there, and only then leaves the exchange to it, so the archive switches the step on. Record, copies and guard are in `update` in the server's data folder, and the old version is beside the new one as `.previous`. The Blood server reports its first start as the app does, and has the guard give up the old version in time. Back by hand: `codevisor-update restore update.json` in that folder. `apps/update-rehearsal/server.test.mjs` goes through all of it with both real servers.

**Intel Macs** only matter for servers without the app. Blood lists `macos-x64` as cross-compile only, with macOS 15 as the minimum and without continuous tests of its own. It would take Intel builds of our native libraries (terminal, networking, SQLite, QuickJS) and of Node and ffmpeg, a cross-build job and tests of our own on an Intel Mac or under Rosetta.

## The Blood updater

One package, used by the app and the server, for all versions after the crossing.

- **Check** one feed file for all programs and systems. The file itself is signed with today's Ed25519 key and names version, build, channel, system, size and SHA-256. Today's server feed only has a checksum from the same address, so whoever controls that address controls the servers.
- **Download** with resume, to the same disk as the install.
- **Verify** size, SHA-256, the feed's signature, a higher build number, the exact file list. On the Mac also `codesign` against our requirement and Gatekeeper.
- **Swap** in one step. Mac: exchange the two app folders. Linux servers: rename folders. Windows can't replace a running program, and the app on Linux belongs to the system, so there each version gets its own folder and a pointer moves.
- **Restart** and watch with the guard. Go back if it doesn't become healthy.

Fetching and installing are two state machines, because fetching may fail and start over without anybody noticing: `checking`, `downloading`, `verifying`, then `ready`, `up_to_date` or `failed` with a reason. Installing uses the guard's states above.

From miso we take the tools behind an interface with fakes for tests, the check of the app against a requirement, the second check right before the swap and the refusal to update from a read-only place. We add the signed feed, channels, the kept version, the health check, and Linux and Windows.

**In the app** the updater is the same program as the guard, `codevisor-update`, and the app only calls it: `check` and `fetch` with the address, the key and the channel in `source.json`, then `prepare` with `plan.json`, which starts the guard. The key is the one in the app's own `Info.plist`, and the download waits on the disk of the app, because exchanging folders works only there. Before the app ends, its server pauses the chats and the page says for how many it waits. If that or anything before it fails, the pause ends and nothing has changed.

**In the server** it is the same program with files of its own, `server-source.json` and `server-plan.json`. A server without the app looks for the package `<system>-server`, downloads to `<root>.fetched` while the chats go on, pauses them, writes the plan and ends. The server of an app only looks, for `<system>-app`, and leaves the rest to the app. `release/stage.mjs` writes the key into `BUILD.json` as `updateKey`, for the app on Linux too. `server.test.mjs` takes a Blood server to its next version and back from one that doesn't start.

The app also keeps answering `app-update-request.json` in the data folder. Phones and other Macs start its update that way, and read in `app-update-status.json` how far it is.

Today's appcast and server feeds stay as long as anyone runs a Swift or TypeScript version.

## Risks

| Risk                                                                            | Answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agents lose the access to folders that people gave them                         | Tried: macOS keeps it for the app, also when the server or an agent opens the folder. After the change the Blood server and its shells opened Desktop and Documents without a question. Nothing has to change for it                                                                                                                                                                                                                                                                           |
| macOS asks for the local network again                                          | macOS knows a program by its `LC_UUID`, and one that it meets for the first time by the identifier of its signature. The Blood server is a new program, so people saw “Allow codevisor-serve to find devices on local networks?”. It has the `LC_UUID` of the app since then, but macOS still asked when the server was faster than the app. Now it also has the identifier of the app: nothing was asked in three updates, each with an id that macOS didn’t know. `check.mjs` looks for both |
| The Keychain asks for a password                                                | Same id and team, main program only. Tried with the browser's key and with made-up sign-in items that the app's own Swift code wrote: no question in either direction. Another identity of the same team was refused                                                                                                                                                                                                                                                                           |
| After a power cut the new version ends before it can start the guard            | Reporting and starting the guard come first in the launch. The server does it too. If both fail, the old app is still in `~/.codevisor/update/old-version`                                                                                                                                                                                                                                                                                                                                     |
| macOS shows "quit unexpectedly" when the new version crashes                    | Until it is `healthy`, the new version catches its crashes, so macOS sees an ordinary end. One that dies before it can do that, for example because a library is missing, still gets the dialog                                                                                                                                                                                                                                                                                                |
| The Mac shuts down in the second in which the new version opens its window      | macOS can end it there, which looks like a crash, and the guard brings the old version back before the power is off. Seen once. Nothing was lost, but that build isn't offered again. The next one is                                                                                                                                                                                                                                                                                          |
| Blood misreads a stored value and writes back less                              | Tests with files from the last Swift version. Unknown fields are kept. Clones exist                                                                                                                                                                                                                                                                                                                                                                                                            |
| Blood app starts but is unusable, and reports `healthy`                         | "Go back" in Settings, and Alpha first                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| The app folder belongs to an administrator                                      | Sparkle asks for the password today. The guard needs the same, once for both ways. See [above](#where-only-an-administrator-may-replace-the-app)                                                                                                                                                                                                                                                                                                                                               |
| Homebrew, disk image and `install.sh` skip the last Swift version and its guard | Step 3 of the first launch                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| A database of many GB makes the crossing slow                                   | Clones, never byte copies. On a disk without clones, only copy if there is room, otherwise don't cross                                                                                                                                                                                                                                                                                                                                                                                         |
| The new app and an old server, or the reverse, share one data folder            | The database lease both servers use. The guard waits until it is free                                                                                                                                                                                                                                                                                                                                                                                                                          |

## Before the switch

What stands between us and offering the new app to people on a Mac, as of January 2, 2027. The way there and back is tried in every case of the [rehearsal](#the-rehearsal), with a large folder and the packaged app. Linux, Windows and servers without the app can follow later, each by itself.

**Decisions of the owner**

| What                                                              | What we recommend                                                                                                                   |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| May a test build go to Apple for notarization?                    | Yes, soon. It is the one step that nobody could try yet. Nothing is published with it                                               |
| Which of the [open points](features/README.md) have to be done?   | About 110 are open and 320 done. Most are checks or rare cases. The owner should see the list of those that a Mac user would notice |
| Which version is the last Swift one?                              | The first after 0.1.122 that has the three points of today's app below                                                              |
| How long does Alpha use the new app before Stable gets it?        | At least two weeks                                                                                                                  |
| Below how much free space does the way back end early?            | 5 GB, and 1 GB on the first day. Today it is 20 GB, so on a Mac with less than that the way back is open for one minute             |
| What happens to servers on Intel Macs?                            | They keep the TypeScript server                                                                                                     |
| Is a version that somebody left on purpose offered to them again? | Yes, when they ask for updates. Today it is refused like one that crashed                                                           |

**Work that is left**

| What                                                                                                                       | Who or what it waits for                                  |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Today's app doesn't offer the new one where the guard couldn't bring it back, and says what helps                          | Ready on a branch. Merging is open again after 0.1.122    |
| Today's app tells us when the new one didn't work and it is back. Now only the person hears it, so we couldn't judge Alpha | The updater's agent, for 0.1.123                          |
| The guard goes into the release of the last Swift version (`CODEVISOR_UPDATE_GUARD`), which today's releases leave out     | The releases' agent, once the owner has named the version |
| The new app shows the apps of plugins inside a chat                                                                        | [Plugin panes](features/plugin-panes.md)                  |
| What the owner picks from the open points                                                                                  | The owner of each [area](features/README.md)              |

**Then, in this order**

- [ ] A notarized build opens on a Mac that never saw Codevisor, and Gatekeeper has no complaint
- [ ] The last Swift version is on Alpha, and its published file crosses and comes back on a rented Mac
- [ ] It is on Stable and stays in the feed for good, also as `last-swift.json` for those who skip it
- [ ] Alpha gets the new app. Every version that came back is explained, and no data was lost
- [ ] Stable gets the new app

Taking the new app out of the feed stops further crossings at any time.

## The rehearsal

`apps/update-rehearsal` runs in a macOS virtual machine, never on a Mac in use. One feed offers both versions, as the real one will: the last Swift version to everybody, and the Blood version from that one on. The Swift side is the published app with the code of this repository in it. The Blood side is either a stand-in with the same identity that tries every permission and Keychain item, or the real client. All are signed with our certificate and not notarized.

### A trial with an old server on a Mac in use

A released server can also be started by itself on a data folder of its own, for example to see how a folder of an old version comes across. Old servers keep less to themselves than that suggests: 0.1.48, 0.1.100 and 0.1.115 stored the chats of their trial in `~/.codex`, the Codex folder of whoever uses the Mac. 0.1.120 keeps them in its data folder.

- **Give each trial a `CODEX_HOME` of its own**, and sign in there by itself. Never copy a sign-in from the Mac. Look into `~/.codex/sessions` after the first message: nothing of the trial may be there. This hasn't been tried with an old server yet.
- **Let the trial work only in a scratch project.** A server adds the projects that other agents know to its list by itself, so choose the project by its folder, not by its place in the list.
- **If something got there anyway**, `codex delete` removes one chat by its id, from Codex's lists too.

### What the rehearsal showed

Before and after are compared by database rows, stored values, preferences, files, Keychain and permissions. **Nothing was lost in any case.**

| Case                                     | What happened                                                                                                                    |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Published app → last Swift version       | An ordinary update                                                                                                               |
| Works                                    | Blood app 18 seconds after asking for the update, healthy one second later                                                       |
| Works, with the real Blood server inside | Healthy 8 seconds after asking. The download is 87 MB instead of 366 MB                                                          |
| Works, in menu bar mode                  | The same, and the setting is still on                                                                                            |
| Crashes at launch                        | Old app back 2 seconds after the second crash. No "quit unexpectedly", and the old app says that it is back                      |
| Damages the data                         | The database has a broken first page, broken pages in the middle, or is cut off. Each time the old app is back one second later  |
| Signed in                                | Still signed in. The test cloud answers the new version with the session that the old one stored                                 |
| Hangs                                    | Old app back after 64 seconds                                                                                                    |
| Power cut while the new version starts   | After the restart the change goes on by itself and ends healthy                                                                  |
| Power cut at every other step            | Tested with made-up versions: the disk is copied before each step, and the guard goes on from each copy                          |
| Going back from a healthy version        | Old app back after 3 seconds, with everything written since. The TypeScript server reads the database that the Blood server used |
| The same build again after a failure     | Refused, with a message                                                                                                          |

**The real Blood client**, with its server inside, went through the same cases. Before the update the Swift app was signed in to a test cloud and had workspaces, a bot and a draft. Again nothing was lost, and the workspaces and the bot were there in the new window.

| Case                                                                                | What happened                                                                                                                                                    |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Works                                                                               | Healthy 8 seconds after asking, one second after it opened                                                                                                       |
| Crashes, twice                                                                      | Old app back one second later, without a dialog                                                                                                                  |
| Crashes before it can say anything                                                  | Old app back after 22 seconds. The guard waits 20 seconds for a version that says nothing                                                                        |
| Each of the three kinds of damage to the server's database                          | Old app back 1 to 2 seconds later                                                                                                                                |
| Two kinds of damage to what the app itself keeps                                    | Old app back 1 to 2 seconds later. The new version ended before it opened a window                                                                               |
| Hangs                                                                               | Old app back after 63 seconds                                                                                                                                    |
| Hangs before it can say anything                                                    | Old app back after 126 seconds, because it gets a second start                                                                                                   |
| Power cut while it starts for the first time                                        | After the restart the change finished by itself. Healthy when the desktop was there                                                                              |
| Going back from a healthy version                                                   | Old app back after 12 seconds. 10 of them are the question whether to quit, which nobody answered                                                                |
| With Settings open, after Settings was closed, or with the question whether to quit | The app ends at once. Going back takes 1.3 seconds                                                                                                               |
| A made-up account with two machines                                                 | The same account, machines and choice for the local network, once each, also after going back                                                                    |
| Drafts and the open chat                                                            | There after the update, after going back, and after the next update                                                                                              |
| 3.4 GB of data with 1,767 chats                                                     | Healthy 7 seconds after the old app ended, 3 of them for looking for damage. Going back takes 2 seconds, and then the old server needs about 30 until it answers |
| The last Swift version was skipped                                                  | The whole way without a click in two minutes, most of it for the download of 350 MB                                                                              |
| Log-out, restart and log-in, with “Open at login”                                   | The app ends at once. After the log-in it opens by itself, with the same chat at the same place                                                                  |

**The packaged app with a large folder:** 3.7 GB, 1,836 chats, 657,178 chat events, on a rented Mac with 14 GB free. The last Swift version was the published Alpha 5015, with the guard.

| After the click | What a person sees                                                                        |
| --------------- | ----------------------------------------------------------------------------------------- |
| 0 s             | Today's update page. Chats go on                                                          |
| 5.6 s           | “Stopping the server”. Chats pause, and the server has ended after half a second          |
| 7 s             | The guard's page in the same place, until the new app has a window. No moment without one |
| 8 s             | “Getting your chats ready” in the new app. It looks for damage for 4 of these seconds     |
| 13 s            | New chat. The chats paused for 7 seconds, and the guard says `healthy`                    |

Going back took 1.1 seconds, and the old server answered after 7.8. Every row was the same after both ways. The change needed about 1 GB of free space. Two runs from Alpha 5012, which has no such page, took 21 and 25 seconds, 3 to 4 of them without a window.

**From one Blood version to the next**, with the app's own updater. Nothing was lost here either.

| Case                                                                                                  | What happened                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Works                                                                                                 | Healthy 6 to 8 seconds after clicking Update. About one second of them without a window                                                                                                                                                                                                                                             |
| A chat works meanwhile                                                                                | The page says “Pausing 1 chat for the update…”. Afterwards the same chat is open and has gone on by itself                                                                                                                                                                                                                          |
| Menu bar mode                                                                                         | The same, without a window before and after                                                                                                                                                                                                                                                                                         |
| Another device asks for it                                                                            | The same, and it can read how far the update is                                                                                                                                                                                                                                                                                     |
| Crashes                                                                                               | The version before is back one second later and says so once                                                                                                                                                                                                                                                                        |
| A standard account, and an app that belongs to an administrator                                       | One question before the chats pause. Healthy 10 seconds after it. A version that crashes or hangs gives its place back without a second question, half a second after the crash, and going back from Settings asks once. Root refuses every version that isn't a whole app of ours, tried with seven kinds. The app keeps its owner |
| Crashes before it can say anything                                                                    | Back after 46 seconds and two starts. Only here macOS shows “quit unexpectedly”: nothing can catch a crash in the first instant                                                                                                                                                                                                     |
| Hangs                                                                                                 | Back after 65 seconds                                                                                                                                                                                                                                                                                                               |
| Damage to the server's database or to what the app itself keeps                                       | Back 1 to 3 seconds later                                                                                                                                                                                                                                                                                                           |
| Going back from a healthy version                                                                     | Back after one second. In Settings with a question before it, also to the Swift version: a file tab, the open chat and the account were there. The first start of the large Swift app then waits some seconds for macOS, which says “Verifying “Codevisor”…”                                                                        |
| With Settings open, after Settings was closed, or with “Are you sure you want to quit?” on the screen | The app ends at once in each case, for an update and for going back                                                                                                                                                                                                                                                                 |

Used from the Blood side without a question: Accessibility, Screen Recording, Full Disk Access, the Desktop and Documents folders, microphone, notifications, local network, the Keychain items of the browser, the sign-in and the device, login item, server agent.

**Servers without the app** went the same way from the real published server (0.1.120): the last TypeScript version after 9 seconds, Blood healthy 3 seconds after asking, and back by hand after 2. They came back by themselves after 4 seconds from each of the three kinds of damage, with what the old server had written at its very end, and after 45 seconds from a version that ends without a word. Each of its two starts gets 20 seconds to appear. On Linux with systemd it takes a few seconds more.

On Windows x64 the same test passed three times in a row, also from the published server: the last TypeScript version after 14 to 16 seconds, Blood healthy after 5, the old server answering 3 seconds after going back by hand, 7 to 11 seconds from damage and 46 from a version that doesn't start. In earlier runs the old server that came back sometimes ended within a second. We never found out why. Since then the guard stays with it for 10 seconds, and it didn't happen again.

**Not proven yet:** notarization, which needs approval. Every program in the bundle has our signature, the hardened runtime and a timestamp, and the only thing macOS misses is the notarization itself.

## Order of work

1. ~~Stand-in app, bundle packaging and signing, first crossing.~~
2. ~~The guard, with the failures above, and the switched-off hook in the Swift app.~~
3. ~~The Blood updater for Mac, Linux and Windows, and the signed feed.~~ Every app and server uses it.
4. ~~The switched-off hook in the last TypeScript server.~~
5. ~~The question of who is responsible for the server's folder access.~~ The app is.
6. ~~The rehearsal again with the real Blood server, and with the real client.~~
7. ~~Going back from Settings, the last Swift version for those who skipped it, and the rehearsal with an account and much data.~~
8. [What the client doesn't do yet](#what-the-client-doesnt-do-yet).
