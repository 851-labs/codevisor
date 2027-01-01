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

## Left

- [ ] (M) Hear one alert for two finishes before I read a remote chat. Hear the next finish after I read it.
- [ ] (M) Hear that a chat needs my answer or hit an error instead of hearing a completion too. Check live changes from both local and remote agents.
- [ ] (M) Reconnect or reopen Codevisor without hearing old completions, questions or errors, including the first time I see a chat.
- [ ] (M) Keep my focused chat silent and read through what I can see, even when I switch windows quickly. Keep Mark Unread until I leave or something new happens.
- [ ] (M) Keep archived chats and workspaces quiet, including a finish arriving as I archive. Only hear about an agent owned by another chat while I have that agent open.
- [ ] (M) Hear just the chosen sound in another chat. In another app, get the banner, sound or both according to my switches, and neither with Chat notifications off.
- [ ] (M) Get a single Notification Center alert on Mac, open the exact chat from it and clear it when read or replaced. (waits for client-mac)
- [ ] (M) Get a single Windows toast, open the exact chat from it and clear it when read or replaced. (waits for client-windows)
- [ ] (M) See the event and chat name, or “Chat” for an unnamed chat. For a bot completion see its message and attachment names. Open the right machine, bot, agent or split pane from the banner.
- [ ] (M) Keep alerts silent in menu bar mode and see why in Settings and when restarting into that mode. (waits for app-life)
- [ ] (M) Keep my three switches and both sound choices after switching from Swift and after relaunch. Start with all three switches on in a new profile.
- [ ] (M) Find the same delivery switches, preview buttons and empty custom sound list in Notifications as in Swift. (waits for client-settings)
- [ ] (M) See whether alerts are allowed, denied, managed or waiting for my choice in General and Notifications. Allow them or open System Settings and see the change on return. (waits for client-settings)
- [ ] (S) Send a test alert on Mac and Windows, see success or permission trouble and stay in the same view when clicking the test.
- [ ] (M) Pick and preview different finished and action sounds from a sorted list, starting with Glass for both. Play the same sounds in Mac banners after relaunch. (waits for client-mac)
- [ ] (M) Add the same short audio formats on Windows as on Mac. Windows currently accepts only 16-bit PCM WAV.
- [ ] (M) Start with no custom sounds, add two with the same name and remove one without losing the other. Check saved CAF files and Mac notification copies after relaunch and removal.
- [ ] (S) See a useful error for empty, unreadable or over-five-second audio, or a failed save or removal. Keep my previous choice when an operation fails.

## Linux verification

With a local scratch server and a simulated agent, two completions before reading left one desktop banner. Its click opened the chat and marked both completions read. A third completion in that focused chat stayed silent. After minimizing the window the next completion produced a new banner. These checks cover Linux desktop delivery. They do not establish remote agent behavior or native Mac and Windows delivery.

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
