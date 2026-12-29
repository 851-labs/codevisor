---
name: codevisor-ios
description: Use when the user wants to install or update a native iOS app on their own iPhone from a Codevisor chat using over-the-air distribution.
---

# Install on iPhone

Run these tools in the Codevisor project chat on the Mac with Xcode. Use the simulator tab for previews.
Give each approval its own execute call with `timeout_ms: 600000` so the user can review the details.

1. Check `await ios.status()` and `await ios.devices()`. Explain any missing requirements. The user signs into their paid Apple Developer team in Xcode on the Mac. Pair the phone with Xcode once. For remote use the phone must already be registered on that team. Never request credentials, certificates or a UDID in chat.
2. Identify the app's shared scheme and relative .xcworkspace or .xcodeproj path in this checkout. Match the team to the project and the phone to the user's request. Clarify ambiguity before presenting setup. If the current setup matches, reuse it. Otherwise call `await ios.request_setup({ project, scheme, teamId, deviceId })` with the identifiers from the previous step. Wait for the user's decision. Stop on cancellation.
3. For a requested build, run `await ios.build()`. A long build may continue as an execute job. Wait for its result, never start a duplicate. If signing fails, report the specific Xcode issue. Keep the same team and app identifier for updates.
4. Only when the user wants to install, pass the returned ID to `await ios.distribute({ buildId })`. This waits for a separate upload approval. Stop if declined. When ready, tell the user to tap Install on iPhone in this conversation, continue in Safari and confirm in iOS. The private link expires. A ready download does not confirm installation.
