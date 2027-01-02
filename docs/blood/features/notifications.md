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

## Verified on Mac

- [x] Relaunch in menu bar mode. Notifications explained the silence. A background finish marked the chat unread without adding a system alert.
- [x] Allow notifications on Mac and send a test alert. Clicking the persistent banner or the Notification Center entry brings the app back to its current view.
- [x] Finish a chat while another app is active. One alert opened the named chat and cleared the unread dot and Notification Center.
- [x] Return from System Settings after disabling and enabling alerts. Notifications showed Off and General showed Allowed without a retry.
- [x] Compare the sound controls with Swift in both themes. The Mac uses circular play icons and a muted empty list.
- [x] Import two files with the same name. Both notification copies matched after relaunch. Removing one reset only its picker to Glass and removed only its copy.
- [x] After relaunch on macOS 26.6.2, Chat finished prepared Hero and Action required prepared Ping. Both files matched the selected sounds byte for byte. The second alert opened the approval and answering cleared its badge.

![Separate sounds retained after relaunch](screens/notification-choices.png)

![The approval alert names the same chat](screens/notification-approval.png)

![A finished chat names its destination](screens/notification-chat.png)

![Sound previews after removing the last import](screens/notification-sounds.png)

## Left

- [ ] (M) Listen to both Mac alerts after relaunch. The Mac used for the file checks had no audio output device. (waits for client-mac-2)
- [ ] (S) Listen to each imported sound on Windows with an audio output. (waits for client-windows)
- [x] (M) Hear of what an agent finished or asked while the connection was lost, once, as soon as it is back.
- [ ] (S) Receive the same alerts from a machine that is connected through the Cloud. (needs an account)

## Verified on Windows

Settings imported WAV, MP3, M4A, AIFF and CAF and invoked each preview. All five non-silent files survived relaunch. Settings rejected a six-second WAV.

With the window minimized on New Chat, a finish gave one banner with the name of the chat. Clicking it restored the window on that chat. Reading the chat on another client took the entry out of the notification center.

## Linux verification

A scratch bot sent a message with an attached text file. Activating its single desktop alert raised the right conversation and cleared the unread count. An attached agent failed silently while nobody was following it. With that agent open and the window minimized, a question produced one Action required banner. After switching back to Code, its action reopened the bot and the exact agent with the pending question.

A chat renamed to an empty title produced “Chat finished” with “Chat” in the body. Its action opened the original chat and cleared its unread count. Whitespace-only titles use the same fallback.

The Linux notification service draws text with its own fonts. On a desktop without emoji support, Swift’s paperclip became a box containing a character number. Linux uses “Attached” before the filenames so the message remains readable. Mac and Windows keep the paperclip.

Two real chats on the scratch server shared a split. With the window minimized, a completion on the opposite side produced one desktop banner. Its action raised the workspace, selected that pane and advanced the read receipt. Both directions worked in light and dark. The split was recreated between runs before the layout fix in #3166.

With a scratch server, a simulated harness and the Linux desktop service, a child completing out of view was silent. Opening its transcript hid the parent immediately. Read receipts now wait until the child text is loaded, including the list of visible chats sent to machines. Finishing while focused stayed silent, and finishing while minimized delivered one banner. Clicking restored that transcript. A different chat’s banner left the reader and opened that chat without reading the child. The reader now supplies its own machine and chat because the selected tab behind it is hidden.

Pausing the client across a completion and workspace archive produced no alert on resume or restore. Tests cover both delivery orders. A later agent archive withdraws an existing error banner when the update arrives. With both the TypeScript and Blood servers, archiving a child without its own tab removed just its Action required banner. In both appearances, the first check 250 ms after the archive response showed the parent’s completion banner alone. No further write or chat switch was needed. The earlier delayed update came from a build predating the navigation fix.

With a real server and an isolated file chooser returning generated sounds, importing Chime twice through the two pickers selected Chime and Chime 2 and played the correct tone once each. Reopening kept both choices. Removing the first reset only its picker to Glass. Read-only storage surfaced both save and removal errors, kept the old selection, and allowed retry. Empty, undecodable and overlong files did not replace either choice.

With two loopback servers and the desktop notification service, an isolated audio monitor recorded a single 530 Hz tone for a finish in another chat and 850 Hz for an error. The focused chat stayed silent. With the window minimized, the switches gave a banner and tone, just a banner, just the tone, or neither with the master off. Each run began with the chat read. Repeated finishes before reading did not play a second sound.

A fresh profile started with all three switches on, Glass for both sounds and an empty custom list. A scratch SQLite profile in the Swift format loaded two distinct CAF selections. After closing and reopening, those choices and the two disabled delivery switches remained. Separately turning off sound survived relaunch too.

Both preview buttons and Send Test Notification used the same saved choices. The test did not navigate. On Linux the permission row is omitted because the desktop service has no app authorization prompt. The permission sample uses Mac device facts.

With two isolated servers and simulated agents, use `--server-data` and `--also-server` with different folders. Give both chats the same title. Two finishes on the second server before reading produced one “Chat finished” banner. Clicking it advanced only that server’s read receipt through both finishes. A focused finish stayed silent, then a background finish produced a new banner. Both servers produced one “Action required” alert per question or error. Clicking opened the right question or failure in light and dark.

With a proxy between client and server and a real notification service, the connection was cut for some seconds. What had been told wasn’t told again, a finish after the cut gave one banner, and so did a finish during it. A chat that was read on another computer meanwhile stays silent. Swift replays what it missed as live events and alerts too.

A cold start with outstanding attention and a server restart produced no old banners. A fresh question after reconnect still rang. Mark as Unread held on the visible chat and cleared after switching away and back or receiving a newer completion. The Blood tests also cover the same session ID on different machines and a delayed focus release from another window.

These checks use the desktop notification service. The Swift reference screens for the opened chats also cover the sidebar, transcript, composer and inspector. Differences in those areas are separate from banner delivery.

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
