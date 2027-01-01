# Voice previews and bot calls

## Configure and call

- Voice flag controls Settings → Voice. Load settings through the local machine. Paste and save a trimmed OpenAI key, show Saved, remove or replace. Choose voice, Hear this voice, Stop. Show saving, unavailable settings, failed preview playback and connection errors. No global call key.
- Call a bot from its conversation, with the phone button at the top right. The button belongs to the bot itself: it is absent while one of the bot's threads or agents is open, and comes back with the conversation. It is also absent while a call with that bot is running. Starting another call ends the active one. Call state belongs to the bot session and its machine. Acquire audio, connect and surface connecting, listening, speaking or muted. Show elapsed time, waveform/level bars, mute/unmute and end. Keep a draggable call pill when moving away. Open the call, avoid clipping on monitor changes and remove controls on hangup.
- Distinguish unavailable device, microphone permission (System Settings), offline host, provider failure, timeout, dropped peer and provider hangup. Dismiss failure or retry. Ignore late callbacks from the previous call. Hang up a server call that finishes connecting after cancellation. Handle long calls without resetting the timer on navigation.

## Relaunch and service

Voice choice and credential state come from `voice` sync. User defaults `voice.callPill.anchor` restores placement on a visible screen. Calls, preview playback and levels are live only. GET/PUT `/v1/voice/settings`, POST `/v1/voice/previews`, POST `/v1/voice/calls` on bot host, DELETE `/v1/voice/calls/{id}`. Watch `sync.changed`, WebRTC gathered/connected/failed, data messages and audio route changes.

**Reconsider** A second call immediately ends the first, even if setup fails. Indicate the current call before switching.

## Left

- [ ] (S) Paste, replace or remove my OpenAI key for voice in Settings, and see that it is saved or why it isn't.
- [ ] (S) Choose the voice and hear it, stop it, and hear it again after it ended. Say when it can't be played.
- [ ] (S) Have the page only while the Voice experiment is on, and go back to another page when it is switched off.

- [ ] (M) Grant or refuse microphone access on Mac and return from System Settings to retry. Waits for client-mac-2.
- [ ] (M) Keep hearing a call when changing audio devices on Mac and Windows. Waits for client-mac-2 and Windows testing.
- [ ] (M) Keep the call controls visible outside the window and restore their position after changing displays.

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

## Blood implementation and differences from Swift

The call stays with its bot session and host when the window changes pages. Opening Voice settings or playing a preview never starts capture. The audio worker sleeps until a job arrives. A call uses the same native channel and Opus build as screen sharing. The voice worker opens VoiceProcessingIO on macOS, a communications stream on Windows, or PipeWire’s echo canceller through the Pulse protocol on Linux. A missing echo filter fails the call before it sends microphone audio.

The pill stays in the client window. It starts above the composer so it leaves the message field free. Dragging stores its relative center and bottom in the local preference row `voice.callPill.anchor`. The position is clamped on resize. Swift uses an independent panel with an absolute screen position in user defaults, so the two positions are independent. A caption appears above the pill when space permits. The peer’s close reason decides whether to show a failure. A normal close can also mean another device took over. The existing API does not identify that device.

Run `./b test apps/client/voice apps/client/window/tests/voice_tests.blood` for the state changes and the sample window. On Linux, `dbus-run-session -- bash apps/client/voice/device/linux/test.sh` creates a private PipeWire server with a null sink, checks preview output, duplex input and output, and cancels setup at eight points. It refuses to run if other audio outputs appear. This check cannot establish echo quality on physical speakers.

### Linux call check

With a scratch server and a private PipeWire null sink, opening a thread hid Call. Returning to the bot restored it. Calling without a key offered Retry and Dismiss. Retrying with a local test provider went from Connecting with mute disabled to a timed call with captions. The provider answered the server’s session request with a real WebRTC peer. The app and the server used the normal call routes.

The speaker monitor received decoded audio. With synthetic input connected to the echo canceller, the peer measured PCM16 peaks above 10,000 before mute, 1 while muted and above 9,000 after unmuting. End call restored the phone button and closed the provider session. This checks transport, controls and device routing. Provider quality, physical echo cancellation and comparison with a Swift call remain open.

### Returning to a call

The summary takes a click back to the original machine and bot. As in the Swift handle, a movement of up to three points still counts as a click. Dragging farther only moves the controls, even if the pointer returns to the start. Keyboard activation opens the bot directly. A call stays muted and keeps its start time through these moves.

Both servers use `session.output_transcript.delta` for live speech. The client also understands the older response transcript events. Only the current turn's words are kept in the pill. Finishing the turn clears the buffer for the next one.

The Linux checks use an isolated server, two scratch profiles, a local WebRTC peer and virtual sound devices. They cover a delayed answer after cancellation, switching bots and a second client calling the same bot. The first client releases its input when the server closes its line. A peer lost without a normal close can only be described as a lost connection. No account or provider credential is needed.

### Recovery and devices

Retry checks the bot's machine before requesting audio. A normal hangup releases the line. A lost connection, an expired call and a provider refusal have separate advice. After a denial the microphone button opens the operating system's privacy settings on Mac and Windows. Returning to the app leaves retry up to the caller.

When the system changes the default device, reopen the local audio stream and echo canceller, keeping the peer, mute choice and clock. Previews only open output. On Linux the synthetic tone moved from the first virtual speaker to the second during one call. The local provider exercised expiry, refusal and disconnect in both appearances. A window test covers retry while offline.
