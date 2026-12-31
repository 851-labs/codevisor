# Attention, notifications and sounds

## Decide whether to alert

- Compare a live change to a known prior session. Newly required input or new unread error takes priority over finished. Finished requires unread count going from zero to positive and an advancing attention sequence. Initial snapshots, replay and manual unread do not announce. Exclude archived sessions/workspaces and owned agents unless followed in an open view.
- Active focused session marks through the visible sequence and suppresses alerts. Manual Mark Unread holds until focus changes or newer live attention arrives. Clear delivered notifications when the session becomes quiet and before replacing its alert.
- Menu bar mode or master off suppresses delivery. Active app with another chat plays only enabled sound. Inactive app schedules a system notification when enabled, otherwise can play sound alone. Ordinary title identifies event, body names chat (fallback Chat). Bot finish uses chat name and message plus attachment names. Clicking opens target server/session except test alerts.
- Settings → Notifications toggles Chat notifications, System notifications and Play sounds independently under master. General links to permission. Show unrequested, granted, denied or managed permission with Allow or System Settings. Send Test Notification reports permission or success. No special keyboard shortcut.

## Sounds, storage and service

Select and preview separate Chat finished and Action required sounds. Both default to Glass. Browse sorted system/custom choices, empty custom list, Add Sound or remove. Reject empty, undecodable or longer than five seconds. Convert to CAF and disambiguate names. Report import/removal failure.

Client SQLite `settings` defaults all three switches on and stores paths. CustomSoundStore owns imported CAF files in the app’s sounds directory. Prepare system notification copies in Library/Sounds. macOS owns authorization. `session.attention.updated`, `session.updated`, `bot.message` and `navigation.changed` supply state. POST `/v1/sessions/{id}/read` or `/unread`. Delivery itself is local.

**Reconsider** Master and system toggles can appear enabled while menu bar mode suppresses all normal delivery. Surface that override here as well as in restart confirmation.

## Parity check

Mark the focused chat unread, allow a background session to finish twice, then focus it. Expect one alert until read. A late focus release from an old window must not clear the new focus.

Related Swift tests include [SessionAttentionCoordinator](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/SessionAttentionCoordinatorTests.swift), [CustomSoundStore](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/CustomSoundStoreTests.swift).

## Swift references

- `packages/swift/CodevisorCore/Sources/CodevisorCore/Notifications` — [SessionAttentionTransition.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Notifications/SessionAttentionTransition.swift), [SessionAttentionCoordinator.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Notifications/SessionAttentionCoordinator.swift), [SessionAttentionWorkspaceFocus.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Notifications/SessionAttentionWorkspaceFocus.swift), [ChatAttentionEvent.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Notifications/ChatAttentionEvent.swift), [ChatNotificationContent.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Notifications/ChatNotificationContent.swift)
- `apps/macos/Codevisor/Notifications` — [ChatNotificationManager.swift](../../../apps/macos/Codevisor/Notifications/ChatNotificationManager.swift)
- `apps/macos/Codevisor/Features/Settings` — [NotificationsSettingsView.swift](../../../apps/macos/Codevisor/Features/Settings/NotificationsSettingsView.swift), [NotificationsSettingsRow.swift](../../../apps/macos/Codevisor/Features/Settings/NotificationsSettingsRow.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore` — [AppSettings.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/AppSettings.swift), [CustomSoundStore.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/CustomSoundStore.swift)
- `apps/macos/Codevisor` — [MainWindowScene.swift](../../../apps/macos/Codevisor/MainWindowScene.swift)

[All areas](README.md)
