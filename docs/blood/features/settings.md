# Settings navigation, privacy and local data

## Navigate

Open Settings with ⌘, and use ⌘[ / ⌘] for local Back/Forward. General is initial selection. Restore parent when backing out of a nested destination. Keep current route and history during this window’s lifetime. Handle shortcut/deep links to machine-specific projects, harness accounts, sandbox pages, plugin catalog, plugin details/lists and account pages. Fall back to parent when an item disappears.

- Account, Machines, Projects, Sandboxes each have their own workflow. Projects also includes Storage disk per machine. Show not connected, destination choice, preparing, copying, brief chat pause to finish and old-copy removal. Report errors and keep unavailable volumes identifiable.
- General, Updates, Notifications, Shortcuts are separate pages. Harnesses, Plugins, Skills and optional Voice manage integrations. Developer is a settings destination even before Developer Mode enables extra palette commands.
- General includes Open at login outside development builds, menu bar mode, Ask before quitting and Ask before closing a working chat (both on initially). Retain archived chats for 7, 30 (default), 90 days or forever. Explain cross-machine deletion of archived chats, attachments and draft images.
- Permissions show Full Disk Access, Screen Recording, Accessibility and Notifications with grant/setup, restart or granted states. Privacy independently controls usage analytics and crash/error reports, both default on. Apply account-wide. Exclude prompts, responses, code, paths, browser content and terminal commands as promised in the privacy footer. Delete app data requires explicit Delete and Restart on this Mac. Tear down local clients, caches, credentials and website data. Surface failures.
- Developer chooses Stable (default) or Alpha, disabled during check/update. Experimental flags for Connected Agents, Developer Mode, Feed, iOS Distribution, Sentry Integration Plugin and Voice default off. iOS Distribution enables project build scripts and signing on Mac with an iPhone handoff. The alternate Sentry plugin uses immediate events in place of polling. Hide unavailable pages. Long forms scroll. Avoid treating a cloud outage as a reset of local settings.

## Storage and service

`client.sqlite` stores `settings` (including legacy beta fallback) and client preferences. OS owns login item and permissions. Sync privacy, retention, feature flags and selected preferences including row details, grouping, pins, heading order, Feed seen, favorite models/projects. GET `/v1/storage`, move via `/v1/storage/move`, PUT `/v1/sync/{namespace}`, follow `sync.changed` and `server.features.updated`. Page-specific calls belong to the respective area.

**Reconsider** Local deletion and automatic retention have very different scopes. Repeat device scope on the final action.

## Left

- [ ] (M) Open Settings in a window of its own, with the size, the sidebar order, the spacing and the switches of the Swift app in light and dark. Today it covers the main window.
- [ ] (M) Change a setting that counts on all my machines: usage analytics, crash reports, the experiments and how long archived chats are kept. Today they are kept only on this computer, and the time for archived chats not at all.
- [ ] (S) Let Codevisor open when I log in, and see when the system has turned that off.
- [ ] (S) Choose Stable or Alpha, with the choice locked while an update is checked or installed. This waits for the updater.
- [ ] (S) Grant Full Disk Access from General and see it change after I come back. Screen Recording and Accessibility are there, and I have tried their buttons only with made-up answers.
- [ ] (M) Delete all app data on this Mac, with Delete and Restart, a clear scope and a message if something couldn't be deleted. The question is there, and nothing is deleted yet.
- [ ] (M) Switch experiments on and see their pages, commands and buttons come and go at once. Only Feed does that so far.
- [ ] (S) Follow a link to a plugin, a list in a plugin, the plugin catalog or an account page. Links to a harness, its sign-in, a project and a sandbox profile work.
- [ ] (M) Choose the disk for a machine's storage, watch the copy and the short pause of its chats, and remove the old copy. Say when a disk is missing. It belongs to Projects, and nobody has started it.
- [ ] (S) Use ⌘[, ⌘] and ⌘F in Settings from the same list as every other shortcut, so that I can change them.

## Parity check

Follow a management link into a nested settings page. Navigate back, change a switch and verify its device or account scope after restart. A disappearing destination must leave valid navigation.

Related Swift tests include [ArchivedChatRetentionSetting](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/ArchivedChatRetentionSettingTests.swift), [FeatureFlagSync](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/FeatureFlagSyncTests.swift), [DeviceDataWipe](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/DeviceDataWipeTests.swift).

## Swift references

- `apps/macos/Codevisor` — [ClientSettingsScene.swift](../../../apps/macos/Codevisor/ClientSettingsScene.swift)
- `apps/macos/Codevisor/Features/Settings` — [SettingsView.swift](../../../apps/macos/Codevisor/Features/Settings/SettingsView.swift), [SettingsRouter.swift](../../../apps/macos/Codevisor/Features/Settings/SettingsRouter.swift), [GeneralSettingsView.swift](../../../apps/macos/Codevisor/Features/Settings/GeneralSettingsView.swift), [ArchivedChatRetentionSection.swift](../../../apps/macos/Codevisor/Features/Settings/ArchivedChatRetentionSection.swift), [PrivacySettingsSection.swift](../../../apps/macos/Codevisor/Features/Settings/PrivacySettingsSection.swift), [DataDeletionSection.swift](../../../apps/macos/Codevisor/Features/Settings/DataDeletionSection.swift), [DeviceDataDeletion.swift](../../../apps/macos/Codevisor/Features/Settings/DeviceDataDeletion.swift), [DeveloperSettingsView.swift](../../../apps/macos/Codevisor/Features/Settings/DeveloperSettingsView.swift), [SyncedPreferences.swift](../../../apps/macos/Codevisor/Features/Settings/SyncedPreferences.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Services` — [ArchivedChatRetention.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/ArchivedChatRetention.swift), [FeatureFlag.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/FeatureFlag.swift), [FeatureFlagSync.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/FeatureFlagSync.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/DeviceData` — [DeviceDataWipe.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/DeviceData/DeviceDataWipe.swift)
- `packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac` — [MacDeviceDataScope.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/MacDeviceDataScope.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore` — [AppSettings.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/AppSettings.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [StorageSection.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/StorageSection.swift), [StorageDiskPicker.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/StorageDiskPicker.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Storage.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Storage.swift)

- Additional sources — [DiagnosticsPrivacyFilter.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Diagnostics/DiagnosticsPrivacyFilter.swift), [AnalyticsClient.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Analytics/AnalyticsClient.swift), [PrivacySettingsSync.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/PrivacySettingsSync.swift)

[All areas](README.md)
