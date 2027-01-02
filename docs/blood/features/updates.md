# Updates, restart and release handoff

## Discover and apply

- Check for Updates from app menu, palette or sidebar footer opens Settings → Updates. No dedicated key. Group app, server and harness versions by machine with separate sandbox checks. Check Again, show last refresh, unknown or missing version, checking, everything current, available, partial failure, offline or unavailable. Background upkeep refreshes on a five-minute interval and handles wake/network recovery.
- Choose Update, Update All or applicable sandbox group. Confirm major changes. Show progress, waiting, pausing chat counts, download, preparation, installation, data update, restart, reconnect and continuing chats. Prevent conflicting operations. Allow Cancel only where supported. Failure offers Details, scrollable/copyable long output and Try Again.
- Plan by machine, machines with the app last. Coordinate harness runs, server updates and holds for app restart. Recheck previous failures before replacing the app. Handle busy chats, another running instance, unknown run state, server migration failure, disconnect during restart and relaunch failure with manual reopen guidance.
- Mac updater selects Stable/Alpha feed, discovers build and release information, downloads, extracts, handles local server and launch agent, passes instance ownership into replacement and relaunches. Failure must unwind the hold. Disable channel change during installation. A check that runs starts over for the new channel. Do not assume a development build can self-update.

## Relaunch and service

Preserve channel and `updateCenter.pendingSession` in client storage. On relaunch reconcile remaining component IDs with newly available versions and recorded server run. Preserve client directory, account references, drafts, queue, pane layout and server data across the replacement. See the [release handoff plan](../UPDATE-PATH.md). Verify takeover with an actual release candidate before shipping a runtime migration.

GET `/v1/update`, POST `/v1/update/apply`, GET/POST/DELETE `/v1/restart/drain` and `/v1/updates/run`, POST `/v1/shutdown`. Harness and sandbox checks use their component routes. Observe `update.changed`, `restart.drain.updated`, `update.run.updated`, `session.updateGate.updated` and app updater callbacks.

**Reconsider** A disconnected host after installation can resemble a failed update. Compare reported build and data readiness before offering to install again.

## Parity check

Update All skips major updates carrying notes. Ask separately before installing one. If a harness run holds paused chats for the app and installation fails, release the hold. An app restart retains the pending session for reconciliation.

Related Swift tests include [UpdateCenter](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/UpdateCenterTests.swift), [AppUpdateHandoff](../../../packages/swift/CodevisorCoreMac/Tests/CodevisorCoreMacTests/AppUpdateHandoffTests.swift), [AppUpdateModel](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/AppUpdateModelTests.swift).

## Left

The page is there for the servers and harnesses of every machine: look, update one or all, watch, cancel, see what failed. What a worker finds on the machines is in `apps/client/updates`.

On the Mac the app updates itself too: it downloads, pauses the chats, ends, and is back with everything in its place. Update All takes it last, and not at all after a server that failed. Nothing is left to do after the restart, because everything else is done by then. Another device can ask for it and sees how far it is. A version that came back after a failed update says so once. `apps/client/installed` knows where the app is and calls the updater, which [the handoff plan](../UPDATE-PATH.md#the-blood-updater) describes. A second copy of Codevisor can't be in the way: the lock allows only one for each data folder.

Running sandboxes stand together by provider, and by account where there are several. A group says the most urgent thing about its servers, updates those that are behind and asks those that said nothing. One that rests isn't asked, because that would wake it. A server that a person installed beside the app has a row of its own, “Codevisor server”, and is updated by itself. Update All does both, the app last.

After an update the page offers the version before, with the last day for it, and asks before it goes back. The chats pause first and go on afterwards, as with an update. The server of this computer gives that version up after seven days. It goes earlier when less than 5 GB of the disk is free, on the first day only with less than 1 GB, and then the page says so and what that freed.

- [x] (S) See sandboxes in a group of their own for each provider, and update those.
- [ ] (S) Publish the app for Linux and Windows in the feed. Linux is ready: with “linux-x64-app linux-arm64-app” in the repository variable `BLOOD_SYSTEMS` the next Alpha builds both with its own version, adds them and their packages to the release and names them in the signed feed, and Stable takes the same files. Windows still needs a job that builds the app with its server and runs `package.ps1`, and a certificate to sign it with.
- [x] (S) On a computer whose server I installed myself, see and update that server too.
- [x] (S) Update the app where only an administrator may replace it. macOS asks with Codevisor’s name, before any chat pauses. Cancel leaves the update on offer, and going back from Settings asks the same way. Only where nobody could replace it, such as on a disk that can only be read, the page says to move Codevisor to your own Applications folder.
- [x] (S) See the page as in the Swift app to the last point, with the spinner in its button and a panel with all that a failed update said.

## Swift references

- `apps/macos/Codevisor/Features/Updates` — [AppUpdateCommands.swift](../../../apps/macos/Codevisor/Features/Updates/AppUpdateCommands.swift), [UpdateCenterView.swift](../../../apps/macos/Codevisor/Features/Updates/UpdateCenterView.swift), [SparkleUpdateController.swift](../../../apps/macos/Codevisor/Features/Updates/SparkleUpdateController.swift), [HeadlessUserDriver.swift](../../../apps/macos/Codevisor/Features/Updates/HeadlessUserDriver.swift), [MacServerAgentController.swift](../../../apps/macos/Codevisor/Features/Updates/MacServerAgentController.swift), [AppRelauncher.swift](../../../apps/macos/Codevisor/Features/Updates/AppRelauncher.swift)
- `apps/macos/Codevisor` — [AppUpkeep.swift](../../../apps/macos/Codevisor/AppUpkeep.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Services` — [UpdateCenter.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/UpdateCenter.swift), [UpdateComponent.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/UpdateComponent.swift), [UpdateAllPlan.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/UpdateAllPlan.swift), [UpdateAllRun.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/UpdateAllRun.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Server` — [ServerUpdateApply.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Server/ServerUpdateApply.swift), [ServerUpdateRun.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Server/ServerUpdateRun.swift), [ServerUpdateStages.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Server/ServerUpdateStages.swift), [ServerUpdateWait.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Server/ServerUpdateWait.swift), [MachineController+ServerUpdate.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Server/MachineController+ServerUpdate.swift)
- `packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server` — [AppUpdateHandoff.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/AppUpdateHandoff.swift), [LocalCodevisorServer+UpdateHandoff.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Server/LocalCodevisorServer+UpdateHandoff.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Status.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Status.swift)

[All areas](README.md)
