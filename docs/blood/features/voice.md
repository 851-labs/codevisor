# Voice previews and bot calls

## Configure and call

- Voice flag controls Settings → Voice. Load settings through the local machine. Paste and save a trimmed OpenAI key, show Saved, remove or replace. Choose voice, Hear this voice, Stop. Show saving, unavailable settings, failed preview playback and connection errors. No global call key.
- Call a bot from its conversation, with the phone button at the top right. The button belongs to the bot itself: it is absent while one of the bot's threads or agents is open, and comes back with the conversation. It is also absent while a call with that bot is running. Starting another call ends the active one. Call state belongs to the bot session and its machine. Acquire audio, connect and surface connecting, listening, speaking or muted. Show elapsed time, waveform/level bars, mute/unmute and end. Keep a draggable call pill when moving away. Open the call, avoid clipping on monitor changes and remove controls on hangup.
- Distinguish unavailable device, microphone permission (System Settings), offline host, provider failure, timeout, dropped peer and provider hangup. Dismiss failure or retry. Ignore late callbacks from the previous call. Hang up a server call that finishes connecting after cancellation. Handle long calls without resetting the timer on navigation.

## Relaunch and service

Voice choice and credential state come from `voice` sync. User defaults `voice.callPill.anchor` restores placement on a visible screen. Calls, preview playback and levels are live only. GET/PUT `/v1/voice/settings`, POST `/v1/voice/previews`, POST `/v1/voice/calls` on bot host, DELETE `/v1/voice/calls/{id}`. Watch `sync.changed`, WebRTC gathered/connected/failed, data messages and audio route changes.

**Reconsider** A second call immediately ends the first, even if setup fails. Indicate the current call before switching.

## Parity check

Stop a preview and replay after natural completion. Interrupt call startup, retry, mute and hang up. Late levels and disconnects from a replaced call must leave the current one intact.

Related Swift tests include [VoiceCallCenter](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/VoiceCallCenterTests.swift), [VoicePreviewPlayer](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/VoicePreviewPlayerTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Voice` — [VoiceSettingsView.swift](../../../apps/macos/Codevisor/Features/Voice/VoiceSettingsView.swift), [VoiceApiKeySection.swift](../../../apps/macos/Codevisor/Features/Voice/VoiceApiKeySection.swift), [VoicePickerSection.swift](../../../apps/macos/Codevisor/Features/Voice/VoicePickerSection.swift), [VoicePreviewButton.swift](../../../apps/macos/Codevisor/Features/Voice/VoicePreviewButton.swift), [VoiceCallPillPanel.swift](../../../apps/macos/Codevisor/Features/Voice/VoiceCallPillPanel.swift), [VoiceCallPillContent.swift](../../../apps/macos/Codevisor/Features/Voice/VoiceCallPillContent.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Voice` — [VoiceSettingsModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Voice/VoiceSettingsModel.swift), [VoicePreviewPlayer.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Voice/VoicePreviewPlayer.swift), [VoiceCallCenter.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Voice/VoiceCallCenter.swift), [VoiceCallLine.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Voice/VoiceCallLine.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Voice` — [VoiceCallToolbarItem.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Voice/VoiceCallToolbarItem.swift)
- `packages/swift/CodevisorVoice/Sources/CodevisorVoice` — [NativeVoiceCallAudio.swift](../../../packages/swift/CodevisorVoice/Sources/CodevisorVoice/NativeVoiceCallAudio.swift), [VoiceCallPeerEvents.swift](../../../packages/swift/CodevisorVoice/Sources/CodevisorVoice/VoiceCallPeerEvents.swift), [VoicePreviewSpeaker.swift](../../../packages/swift/CodevisorVoice/Sources/CodevisorVoice/VoicePreviewSpeaker.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Voice.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Voice.swift)

[All areas](README.md)
