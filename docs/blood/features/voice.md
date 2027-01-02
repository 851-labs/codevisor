# Voice previews and bot calls

## Configure and call

- Voice flag controls Settings → Voice. Load settings through the local machine. Paste and save a trimmed OpenAI key, show Saved, remove or replace. Choose voice, Hear this voice, Stop. Show saving, unavailable settings, failed preview playback and connection errors. No global call key.
- Call a bot from its conversation, with the phone button at the top right. The button belongs to the bot itself: it is absent while one of the bot's threads or agents is open, and comes back with the conversation. It is also absent while a call with that bot is running. Starting another call ends the active one. Call state belongs to the bot session and its machine. Acquire audio, connect and surface connecting, listening, speaking or muted. Show elapsed time, waveform/level bars, mute/unmute and end. Keep a draggable call pill when moving away. Open the call, avoid clipping on monitor changes and remove controls on hangup.
- Distinguish unavailable device, microphone permission (System Settings), offline host, provider failure, timeout, dropped peer and provider hangup. Dismiss failure or retry. Ignore late callbacks from the previous call. Hang up a server call that finishes connecting after cancellation. Handle long calls without resetting the timer on navigation.

## Relaunch and service

Voice choice and credential state come from `voice` sync. Swift uses `voice.callPill.anchor` for placement. Blood saves the panel position with the other windows. Calls, preview playback and levels are live only. GET/PUT `/v1/voice/settings`, POST `/v1/voice/previews`, POST `/v1/voice/calls` on bot host, DELETE `/v1/voice/calls/{id}`. Watch `sync.changed`, WebRTC gathered/connected/failed, data messages and audio route changes.

**Reconsider** A second call immediately ends the first, even if setup fails. Indicate the current call before switching.

## Left

- [ ] (M) Change and lose a device during a whole call on a Mac, also while muted, and check mute and elapsed time. The states and the device were each tried alone, the device with virtual cables.
- [ ] (L) Call with a combined sound device on a Mac, such as a multi-output device as the speaker. It needs an echo canceller of our own, which today's app has. The Mac's refuses such a device, and the real one inside it too.
- [ ] (M) Plug a headset in and out during a call on Windows. The shared part handles it and the Windows part reports it, but nobody has tried: none of the machines has one.
- [ ] (M) Dictate with the real OpenAI service. So far a stand-in on this computer answered, because nobody has given a key for it.
- [ ] (M) Dictate on Windows. The microphone opens together with the speakers there, as for a call, and nobody has tried it.
- [ ] (S) Dictate into the field on a Mac with a microphone that was refused, and in German.
- [ ] (S) Look at the floating panel with a caption on a Mac in dark. In light on macOS 26 it looks right.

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

## Mac checks on 26.6.2

The packaged client includes the microphone purpose string and signs the app with the audio input entitlement in both developer and release builds. With no audio devices, the developer package showed [the device warning with Retry and Dismiss](screens/voice-mac-no-device.png) before requesting permission. Retry checked again. Dismiss returned to the bot.

For the remaining checks a separate developer package replaced hardware I/O with a generated microphone tone and a PCM meter. It kept the system permission request and the call worker. The scratch server used a local WebRTC peer and a local WebSocket endpoint. No provider account or physical microphone was involved.

- [x] Allow the [first microphone request](screens/voice-mac-prompt.png) and connect. In another bundle, deny it, open Settings from [the permission warning](screens/voice-mac-denied.png) and enable only that app. macOS required the app to quit. Choosing Later and retrying still showed the warning. After quitting and reopening, the call connected.
- [x] Keep [the panel visible above another app in light and dark appearances](screens/voice-mac-panels.png). Click the bot name to bring its conversation back. The panel used to draw [a blank rectangle below the controls](screens/voice-mac-before.png) when there was no caption.
- [x] Before the panel left the keyboard to the main window, tab to [End call](screens/voice-mac-keyboard.png), Shift-Tab back to the microphone and press Return to unmute. The peer measured input peaks above 12,000 before mute, 1 during mute and above 12,000 after unmuting. Generated audio from the peer continued reaching the client while muted. Tabbing back to End call and pressing Return hung up.
- [x] Drag the call to a temporary second display and remove that display. The panel returned to the original display with the timer running. Hang up and start a new call. It opened at the recovered position.

## How a Mac writes down speech

The Swift library of the client has the microphone, the language and both recognisers, in `packages/swift/CodevisorMacHost/Sources/CodevisorMacHost/Dictation`. It needs macOS 26. `DictationStage` is the whole of what a dictation can be: asking, preparing, opening, listening, finishing or over. Everything that happens goes through it in one line, so nothing opens the microphone before the press, the permission and the language, and every end closes it.

**Two recognisers, two analyzers.** `DictationTranscriber` has the live words and `SpeechTranscriber` the better text, which comes a sentence at a time, mostly after 3 to 8 seconds and in one long sentence after 13. In one analyzer the better text was whole up to 2.8 s after the end of somebody who speaks without a pause, and in two of them after 0.1 to 0.6 s. When a better piece arrives, only the live one is asked to settle what it has. Asked of both, the better text got dots and wrong words in place of what was said. What was said after that piece stays, cut by the time of each word. The live one settles everything up to the present, which cut the word being spoken in two. So it is asked in the next quiet tenth of a second. Speech without pauses had one every 2.5 s at the latest, and in a room that is never quiet it is asked after 3 s.

**Language.** It is the first of the person's preferred languages that the Mac can write down. A Mac keeps five languages for one app at most, so the app gives back the ones it no longer needs. The system said nothing about the progress of a download on macOS 26.6: it stayed at 0 for 55 to 82 s. After a download the recogniser gets ready before the microphone opens, because its first words came up to half a minute late otherwise.

**From sound files**, with synthetic voices:

| Mac                                 | Language                | First word after the microphone | Whole after the end |
| ----------------------------------- | ----------------------- | ------------------------------- | ------------------- |
| Apple silicon, macOS 27             | English, both           | 0.6 s                           | 0.04 to 0.14 s      |
| Apple silicon, macOS 27             | English, the first only | 0.6 s                           | 0.03 to 0.6 s       |
| Virtual, macOS 26.6, the first only | Italian                 | 0.6 s                           | not measured        |
| Virtual, macOS 26.6, the first only | English                 | 5.5 s on a busy Mac             | 0.1 s               |

Ten seconds of speech took about 0.15 s of the app's own processor time and 19 MB. The system's own process does the rest.

**With a microphone**, on the virtual Mac with macOS 26.6, whose microphone is a virtual cable that the same recording was played into:

- macOS asks for the microphone only, and for no permission to recognise speech. The app needs no `NSSpeechRecognitionUsageDescription`.
- The microphone runs 0.2 s after the start, and up to 1 s on a busy Mac.
- After finishing, the last words came within 0.08 s. After cancelling, the microphone was off within 0.03 s and no more words came.
- Refused, a dictation ends with `microphone-denied`. So does the next one, without asking again.
- In the message field of the packaged app the first word came 0.5 to 0.7 s after the wave began to move, in eight sentences read from a film. Once, in the first dictation after the start, it took 1 s.
- The real output of both recognisers, recorded on another Mac and played into the field, replaced three passages of 80 to 200 characters. The caret stayed at the end and no line jumped.

Not tried: a real voice, in a real room and with a real microphone. Nor what happens when a headset is taken off while somebody speaks. The next microphone should take over then.

## Blood implementation and differences from Swift

The call stays with its bot session and host when the window changes pages. Opening Voice settings or playing a preview never starts capture. The audio worker sleeps until a job arrives. A call uses the same native channel and Opus build as screen sharing. The voice worker opens VoiceProcessingIO on macOS, a communications stream on Windows, or PipeWire’s echo canceller through the Pulse protocol on Linux. A missing echo filter fails the call before it sends microphone audio.

A desktop call gets a single floating capsule, as in Swift. Drag the name to move it or click to return to the bot. The main window keeps retry and dismissal after failure. Headless previews show the pill in the main window so it is still visible in a single screenshot. Their relative anchor is independent of the desktop position.

On X11 the panel starts near the bottom of the display under the pointer. The next call reuses its position, constrained to an available work area. Wayland placement and stacking belong to the compositor. Mac uses the kit’s native panel placement. On Windows all of the panel that takes no press itself moves it, its margin shows the desktop, and it keeps its size in points when the scale changes. Windows remembers only the corner under the current user’s panel settings and fits it to the nearest work area.

The peer’s close reason decides whether to show a failure. A normal close can also mean another device took over. The existing API does not identify that device.

Run `./b test apps/client/voice apps/client/window/tests/voice_tests.blood` for the state changes and the sample window. On Linux, `dbus-run-session -- bash apps/client/voice/device/linux/test.sh` creates a private PipeWire server with a null sink, checks preview output, duplex input and output, and cancels setup at eight points. It refuses to run if other audio outputs appear. This check cannot establish echo quality on physical speakers.

### Linux call check

With a scratch server and a private PipeWire null sink, opening a thread hid Call. Returning to the bot restored it. Calling without a key offered Retry and Dismiss. Retrying with a local test provider went from Connecting with mute disabled to a timed call. The provider answered the server’s session request with a real WebRTC peer. The app and the server used the normal call routes.

The speaker monitor received decoded audio. With synthetic input connected to the echo canceller, the peer measured PCM16 peaks above 10,000 before mute, 1 while muted and above 9,000 after unmuting. End call restored the phone button and closed the provider session. This checks transport, controls and device routing. Provider quality, physical echo cancellation and comparison with a Swift call remain open.

### Returning to a call

The summary takes a click back to the original machine and bot. As in the Swift handle, a movement of up to three points still counts as a click. Dragging farther only moves the controls, even if the pointer returns to the start. Keyboard activation opens the bot directly. A call stays muted and keeps its start time through these moves.

Captions float above the controls in the same glass. They show the newest two lines, and go five seconds after the last word. The window keeps room for them during the whole call, so the controls don't move when somebody speaks. Only the capsule and the caption take the pointer, and a press beside them goes to the window below. On the Mac a press on the panel leaves the keyboard with the window that has it, as in the Swift app, so Tab no longer reaches the panel there. On Windows the panel lets everything through from the moment that the pointer is beside its parts until it isn't any more. A region would do the same and cut off the soft shadows. A finger beside the parts is still taken there.

The Linux checks use an isolated server, two scratch profiles, a local WebRTC peer and virtual sound devices. They cover a delayed answer after cancellation, switching bots and a second client calling the same bot. The first client releases its input when the server closes its line. A peer lost without a normal close can only be described as a lost connection. No account or provider credential is needed.

### Recovery and devices

Retry checks the bot's machine before requesting audio. A normal hangup releases the line. A lost connection, an expired call and a provider refusal have separate advice. After a denial the microphone button opens the operating system's privacy settings on Mac and Windows. Returning to the app leaves retry up to the caller.

When the system changes the default device, reopen the local audio stream and echo canceller, keeping the peer, mute choice and clock. `voice/live/route.blood` has the states: opening, ready, switching and gone. Without any device the line stays and hears silence, the panel says "No device", and the app tries again every second. After a minute the call ends, because it costs money and nobody can say a word. What the bot says meanwhile isn't kept. A device that is missing when the call begins still ends it at once. The tests play a computer whose devices change.

After a change the app waits a quarter of a second before it opens the new devices. An echo canceller that takes speakers while they wake up hears nothing for as long as it is open.

On Linux the stream for the speakers must not ask the sound server to adapt its latency. With two devices that run on clocks of their own, as a headset’s microphone and a screen’s speakers do, the server’s echo canceller then dropped three quarters of what somebody said. `device/linux/test.sh` counts the frames while something talks. A whole call was tried with a local WebRTC peer that measured each second: another microphone, other speakers, both while muted, and the sound server gone and back, with 50 frames a second all the way.

On a Mac the system tells when it chose another microphone or speaker, and the app hears of it at once. The echo canceller doesn't count as a new device. A device that says nothing for two seconds counts as broken, because one that is pulled out need not give an error. A preview follows another speaker by itself. `voice/device/mac/test.sh` changes the devices under an open call. It needs a Mac with two virtual cables, such as BlackHole 2ch and 16ch, and somebody who allows the microphone on its screen, and it refuses to listen to a real microphone. Speech came in again after each change, 1.3 to 1.9 s after it on a virtual Mac with macOS 26.6. With both cables pulled out the device said at once that there is none, and a call that opened after they were back heard speech.

While a combined device is the default, macOS makes its echo canceller useless from the start, and it refuses the real device as well. The call says so, and its button opens Sound in System Settings. Previews play on such a device. To make the real device the default for a moment works, but it changes the sound of the whole Mac for up to two seconds, so the app doesn't do it.

On Linux our own echo canceller can become the default microphone. The app remembers the defaults from before it and ignores its own, or it would start over forever. Previews only open output. On Linux the synthetic tone moved from the first virtual speaker to the second during one call. The local provider exercised expiry, refusal and disconnect in both appearances. A window test covers retry while offline.

### Settings and panel checks

Only voice sync on the local server reloads the selection. Feature flag sync refreshes the experiment separately. A gap in updates refreshes both. This keeps unrelated changes from interrupting playback or clearing an edit.

In light and dark on Linux, the scratch server accepted a replacement key, removal and a fresh save. The voice menu changed the stored choice. Synthetic previews ended, replayed and stopped on request. With the sound server unavailable the page suggested checking the speakers. Switching the experiment off returned to General and switching it on restored the row.

In a private X11 desktop the panel stayed above another page and worked with the main window minimized. Clicking the name raised the minimized window. Alt+Tab, Tab and Return reached mute and hangup. Opening a new call restored its dragged position. Replacing the saved coordinates with a point beyond the desktop brought the entire panel back within the visible area.

### Comparing the call panel

The Swift reference runner targets the main window and Settings. Its server provides the voice settings fixture, with no live call or simulated audio peer to create the separate floating panel. In `./b compare --list`, `chat-calls` is a transcript of tool calls and `settings-voice` is the settings page. Neither captures the Swift panel. Until there is an in-call Swift fixture, use the Swift views above for geometry and compare desktop captures of a synthetic call.

The 52-point capsule has a 36-point bot portrait, 32-point microphone and 48 by 32 end button. The window leaves 24 points on every side for the shadow. Composited X11 uses an alpha surface and limits pointer input to the capsule. On X11 without compositing the server clips the window itself to that outline, giving up the shadow to keep the surrounding desktop visible.

## Dictation

A microphone beside Send writes what somebody says into the message, in a chat, New Chat, a side chat, with a bot and in the sheet of the feed. It is behind a switch of its own under Developer, off at first.

**In the field.** A waveform takes the place of the bottom row, with Cancel at the far left, the time, and a check where Send was. A second press where the microphone was hits nothing, so nobody throws words away by accident. Words that may still change are paler. They land at the caret with the spaces they need, in small letters inside a sentence. Only words that are surely no names lose their capital, because a name looks the same to us.

**Ending it.** Return, the check or ⇧⌘Space keep the words. Escape brings back the text, the selection and the steps to undo, and doesn't stop a working agent. Typing keeps the words and ends it, and so does going to another page. Silence never ends it. All of it is one step to undo.

**Who writes.** `client.dictation.field` is the part that every text field holds, and it only knows the service `client.dictation`. Behind that `dictation/live/worker.blood` chooses the recogniser, and each has a file. All of them tell the same news, which `dictation/live/news.blood` describes.

|            | The Mac's own                                     | OpenAI                                                           |
| ---------- | ------------------------------------------------- | ---------------------------------------------------------------- |
| Where      | macOS 26 and newer                                | everywhere else, and for languages the Mac can't                 |
| Sound goes | nowhere                                           | from this computer's server to OpenAI, with the person's own key |
| Costs      | nothing                                           | $0.017 a minute in January 2027, while the microphone is on      |
| First word | 0.6 s, measured on a Mac with macOS 27 in English | not measured with the real service                               |

On the Mac two recognisers run, each in an analyzer of its own. `DictationTranscriber` writes the live words, and `SpeechTranscriber` replaces them once with its better text, in pieces of 3 to 8 seconds. That text is whole 0.1 to 0.6 s after the microphone goes off, where one analyzer for both took up to 3 s. Where `SpeechTranscriber` isn't available, as on virtual Macs, the first does it alone. A first word within a third of a second was the aim, and neither gets there.

Whether a Mac can write down the person's language is known 0.1 to 0.2 s after the first question. Until then the settings name nobody. A dictation that starts sooner starts on the Mac and says so if it can't. It never goes to OpenAI instead, because nobody has said so yet.

The key never leaves the server. The app sends it sound over `/v1/voice/dictation/socket`, and hears back which words are settled. OpenAI's live model finds no pauses itself, so the server ends a piece after 0.6 s of quiet.

Both servers have the socket and answer the same. The whole way was tried on Linux with a virtual microphone, the real Node server and a stand-in for OpenAI, and the Blood server with a small program in place of the app: words, a long silence, a missing key and the microphone going off.
